# SkyPredict AI - Complete Code Explanation

## Project Architecture

```
Flight Delay AI/
├── backend/
│   ├── app.py              ← Main Flask API (prediction engine)
│   ├── weather_service.py  ← Real-time weather from Open-Meteo API
│   ├── flight_service.py   ← Live flight data from AirLabs API
│   └── train_model.py      ← XGBoost model training script
├── frontend/
│   └── src/components/
│       ├── PredictionPanel.js   ← Delay prediction UI
│       ├── FlightBoard.js       ← Live departures board
│       ├── Globe.js             ← Three.js 3D globe
│       └── *.css                ← Component styles
├── models/
│   ├── xgb_model.pkl       ← Trained XGBoost binary classifier
│   ├── xgb_booster.json    ← Native booster (for deployment)
│   ├── encoders.pkl         ← Sklearn LabelEncoders
│   ├── encoders_simple.json ← Dict-based encoders (no sklearn needed)
│   ├── feature_cols.json    ← 25 feature column names
│   └── metrics.json         ← Model evaluation results
├── api/
│   └── index.py            ← Vercel serverless deployment (lightweight)
└── data/
    └── (BTS 2015 dataset - 5.7M flights, not in repo)
```

---

## BACKEND: app.py — Line-by-Line Explanation

### Section 1: Imports & Setup (Lines 1-31)

```python
from flask import Flask, request, jsonify   # Web framework for REST API
from flask_cors import CORS                 # Cross-Origin Resource Sharing (frontend can call backend)
import pickle                               # Deserialize saved model files
import json                                 # Parse JSON config files
import numpy as np                          # Numerical arrays for model input
import math                                 # Mathematical functions
import os                                   # File path operations
from datetime import datetime               # Timestamps for API responses
```

**Why Flask?** Lightweight Python web framework. Perfect for ML APIs - no overhead, easy JSON responses.

**Why CORS?** Frontend runs on different port (3000) than backend (5000). Without CORS, browser blocks the API calls.

```python
try:
    from weather_service import get_weather, get_all_weather
    WEATHER_ENABLED = True
except ImportError:
    WEATHER_ENABLED = False
```

**Graceful degradation** — if weather API key isn't configured, app still works without live weather. Same pattern for flight service.

```python
app = Flask(__name__)         # Create Flask application instance
CORS(app)                     # Allow all origins (for development)
MODEL_DIR = os.path.join(os.path.dirname(__file__), '..', 'models')  # ../models/ relative to app.py
```

---

### Section 2: Model Loading (Lines 33-89)

```python
import xgboost as xgb

_booster_path = os.path.join(MODEL_DIR, 'xgb_booster.json')
if os.path.exists(_booster_path):
    _booster = xgb.Booster()
    _booster.load_model(_booster_path)
    USE_BOOSTER = True
else:
    with open(os.path.join(MODEL_DIR, 'xgb_model.pkl'), 'rb') as f:
        model = pickle.load(f)
    USE_BOOSTER = False
```

**Two loading paths:**
1. **Native Booster** (xgb_booster.json) — doesn't need scikit-learn. Used in production.
2. **Pickle model** (xgb_model.pkl) — XGBClassifier with full sklearn API. Used locally.

```python
_enc_json_path = os.path.join(MODEL_DIR, 'encoders_simple.json')
if os.path.exists(_enc_json_path):
    with open(_enc_json_path, 'r') as f:
        _raw_enc = json.load(f)

    class DictEncoder:
        def __init__(self, mapping):
            self._map = mapping
        def transform(self, values):
            return [self._map.get(v, 0) for v in values]

    encoders = {k: DictEncoder(v) for k, v in _raw_enc.items()}
```

**What are encoders?** XGBoost needs numbers, not strings. Encoders map:
- `'DL'` → `2` (Delta is the 3rd carrier alphabetically in training data)
- `'ATL'` → `15` (Atlanta's index in the airport list)
- `'JFK'` → `87` (JFK's index)

**DictEncoder** replaces sklearn's LabelEncoder with a simple Python dictionary lookup. Same output, no 150MB dependency.

```python
class _BoosterWrapper:
    def __init__(self, booster, feature_names):
        self._booster = booster
        self._feature_names = feature_names

    def predict_proba(self, features):
        dmat = xgb.DMatrix(features, feature_names=self._feature_names)
        preds = self._booster.predict(dmat)
        return np.column_stack([1 - preds, preds])  # [P(on-time), P(delayed)]

    def get_booster(self):
        return self._booster
```

**Why the wrapper?** The rest of the code calls `model.predict_proba()` (sklearn interface). This wrapper makes the native Booster respond to the same method calls. Pattern: **Adapter Pattern**.

---

### Section 3: Static Data (Lines 92-107)

```python
CARRIERS = {
    'AA': 'American Airlines', 'DL': 'Delta Air Lines', ...
}
AIRPORTS = {
    'ATL': ('Atlanta', 0.92), 'ORD': ('Chicago', 0.88), ...
}
```

**Airport congestion scores** (0.0 to 1.0): derived from BTS data.
- 0.92 = ATL (busiest US airport, handles 900+ daily departures)
- 0.75 = LAS (lower traffic)

These drive the congestion modifier in predictions.

---

### Section 4: calibrate_probability() (Lines 110-158)

**THE MOST IMPORTANT FUNCTION** — This is why predictions are realistic.

```python
def calibrate_probability(raw_prob, dep_hour=12, carrier='AA', month=6, day_of_week=3, origin_congestion=0.80):
```

**Problem it solves:** The XGBoost model has one feature (prior_leg_delay) with 80.7% importance. This makes it extremely binary — either very high or very low. Real-world delays are more nuanced.

**Solution:** Scenario-based calibration. We compute what the delay probability SHOULD be based on empirical BTS statistics, then let the model adjust ±20%.

#### Step 1: Time-of-day prior (from BTS statistics)
```python
if dep_hour < 9:     time_prior = 0.10   # Morning: aircraft fresh, no cascading
elif dep_hour < 12:  time_prior = 0.15   # Late morning: delays starting
elif dep_hour < 15:  time_prior = 0.22   # Early afternoon: moderate
elif dep_hour < 18:  time_prior = 0.30   # Afternoon: building delays
elif dep_hour < 21:  time_prior = 0.38   # Evening: high cascading
else:                time_prior = 0.45   # Night: worst cascading + crew limits
```

**Source:** BTS data shows 3x more delays at 8PM vs 6AM. Delays ACCUMULATE through the day because aircraft fly multiple legs.

#### Step 2: Modifier factors
```python
carrier_mod = {'NK': 1.5, 'F9': 1.4, ..., 'HA': 0.7, 'DL': 0.8}.get(carrier, 1.0)
```
- Spirit (NK) = 1.5x multiplier (50% worse than average)
- Hawaiian (HA) = 0.7x (30% better — shorter routes, less congestion)
- Delta (DL) = 0.8x (20% better — large hub-and-spoke with buffers)

```python
season_mod = 1.2 if month in [12, 1, 2] else (1.1 if month in [6, 7, 8] else 0.9)
```
- Winter: +20% (snow, de-icing, low visibility)
- Summer: +10% (thunderstorms in afternoons)
- Spring/Fall: -10% (mild weather)

```python
cong_mod = 1.0 + max(0, (origin_congestion - 0.80)) * 1.5
```
- ATL (0.92): modifier = 1.0 + (0.92 - 0.80) * 1.5 = 1.18
- PHX (0.74): modifier = 1.0 + 0 = 1.0 (below threshold)

#### Step 3: Combine into scenario prior
```python
scenario_prior = min(0.75, time_prior * carrier_mod * season_mod * cong_mod * weekend_mod)
```

**Example:** Spirit, ATL, 6PM, December, Friday:
- time_prior = 0.30 (evening)
- carrier_mod = 1.5 (Spirit)
- season_mod = 1.2 (winter)
- cong_mod = 1.18 (ATL)
- weekend_mod = 1.1 (Friday)
- Result: 0.30 * 1.5 * 1.2 * 1.18 * 1.1 = **0.70** (70% delay risk)

#### Step 4: Model provides directional signal
```python
if raw_prob >= 0.6:    blended = scenario_prior * 1.2   # Model says HIGH → boost 20%
elif raw_prob <= 0.25: blended = scenario_prior * 0.8   # Model says LOW → reduce 20%
else:                  blended = scenario_prior          # Model uncertain → use prior
```

**Key insight:** The model doesn't SET the probability — it ADJUSTS it. This prevents the 0% or 100% predictions that pure model output would give.

---

### Section 5: build_features() (Lines 161-315)

Transforms user inputs (carrier, origin, dest, time) into a 25-dimensional feature vector the XGBoost model expects.

#### Prior Leg Delay Estimation
```python
if dep_hour < 9:
    prior_leg_delay = 0   # Aircraft parked overnight — no prior delay
elif dep_hour < 11:
    prior_leg_delay = (base_prior + cong_boost * 0.05) * cm  # Small risk
else:
    prior_leg_delay = (base_prior + cong_boost + season_boost + weekend_boost) * cm
```

**Why this matters:** `prior_leg_delay` is the #1 feature (80.7% importance). It represents "how many minutes late was this aircraft's PREVIOUS flight?" We can't know this in advance for a prediction, so we ESTIMATE it based on:
- Time of day (later = more accumulated delays)
- Carrier reliability (Spirit aircraft are more often late)
- Airport congestion (hub airports have more cascading)
- Season (winter/summer add weather delays)

#### Cyclical Time Encoding
```python
dep_hour_sin = np.sin(2 * np.pi * dep_hour / 24)
dep_hour_cos = np.cos(2 * np.pi * dep_hour / 24)
```

**Why sin/cos?** Hour 23 and hour 0 are one hour apart, but numerically they're 23 apart. Sin/cos encoding makes the model understand that time wraps around. Same for month (December → January).

#### Novel Features (our contribution)
```python
fuel_load_factor = min(1.0, fuel_load / 25000)  # Normalized fuel weight
est_leg_number = max(1, min(8, (dep_hour - 5) / 2.5 + 1))  # Aircraft utilization
cumulative_fatigue = max(0, (est_leg_number - 1) * est_air_time * 0.7)  # Air time today
```

**These are NOT in standard delay prediction models.** They simulate:
1. **Fuel load** — heavier planes need longer refueling, causing gate delays
2. **Aircraft leg number** — 6th flight of the day has more accumulated wear
3. **Cumulative fatigue** — total air hours affects crew and maintenance pressure

#### Final Feature Vector
```python
features = np.array([[
    carrier_enc, origin_enc, dest_enc, dep_hour, day_of_week, month,
    distance, origin_congestion, dest_congestion, prior_leg_delay,
    taxi_out, is_evening, is_winter, is_summer, is_weekend,
    route_congestion, dep_hour_sin, dep_hour_cos, month_sin, month_cos,
    fuel_load_factor, refuel_time_min,
    leg_number_norm, fatigue_norm, time_since_last,
]])
```

25 features total. Shape: `(1, 25)` — one sample, 25 dimensions.

---

### Section 6: /api/predict Endpoint (Lines 318-800)

The main prediction endpoint. Called when user clicks "Predict Delay Risk".

#### Flow:
1. Parse user input (carrier, origin, dest, dep_hour, etc.)
2. Build 25-feature vector via `build_features()`
3. Get raw model probability: `model.predict_proba(features)[0][1]`
4. Calibrate: `calibrate_probability(raw_prob, ...)`
5. Adjust for live weather (if available)
6. Classify risk level (LOW/MEDIUM/HIGH)
7. Estimate delay duration in minutes
8. Generate human-readable delay reasons
9. Compute downstream cascade chain (next flights this aircraft will fly)
10. Generate SHAP explanations (feature contributions)
11. Find alternative lower-risk flights
12. Compute seasonal route analysis

#### Delay Duration Estimation (Lines 355-387)
```python
carrier_avg_delay = {'NK': 55, 'F9': 52, ..., 'HA': 28, 'DL': 33}
base_delay_min = carrier_avg_delay.get(carrier, 40)
if dep_hour >= 20: base_delay_min = int(base_delay_min * 1.4)  # Evening = longer delays
if month in [12, 1, 2]: base_delay_min = int(base_delay_min * 1.15)  # Winter = longer
```

**Logic:** When a delay DOES occur, how long is it typically?
- BTS data: average delay = 45 min, median = 25 min
- Spirit delays average 55 min (tight operations, fewer recovery options)
- Hawaiian delays average 28 min (shorter routes, better buffer)

#### Cascade Chain Simulation (Lines 621-693)
```python
accumulated_delay = 0
if prob >= 0.40:
    accumulated_delay = int(15 + (prob - 0.40) * 80)
```

Simulates what happens to the NEXT 2 flights this aircraft is scheduled to fly. If this flight is delayed 30 min, the next flight starts 30 min behind. Turnaround time (35 min buffer) can absorb some, but cascading often gets worse through the day.

**Crew timeout check:**
```python
duty_hours = next_hour - max(5, dep_hour - 1)
crew_timeout = duty_hours >= 12
```
FAA Part 117: pilots cannot fly more than 9-14 hours per duty period. If accumulated delays push past this limit, the airline MUST replace the crew — causing 1-3 hour additional delays.

#### SHAP Explanation (Lines 697-739)
```python
dmat = xgb.DMatrix(features, feature_names=feature_cols)
contribs = model.get_booster().predict(dmat, pred_contribs=True)
```

**XGBoost native pred_contribs** — equivalent to SHAP values but computed directly by the tree structure. Each feature gets a contribution score:
- Positive = pushes prediction toward "delayed"
- Negative = pushes toward "on-time"

Returns top 8 features sorted by absolute impact.

#### Alternative Suggestions (Lines 741-764)
```python
for ac in alt_carriers:
    for ah in alt_hours:  # [7, 8, 9, 10]
        alt_prob = calibrate_probability(alt_raw, ah, ac, month, day_of_week, alt_cong)
        if alt_prob < prob * 0.6:  # Only suggest if 40%+ better
            best_alts.append({...})
```

Runs the full model for every carrier × early hour combination, finds options with at least 40% lower risk. Returns top 3 sorted by probability.

#### Route History (Lines 766-798)
```python
for s_name, s_months in [('Winter', [12,1,2]), ('Spring', [3,4,5]), ...]:
    for sm in s_months:
        for sh in [8, 12, 17]:  # sample morning, noon, evening
            sp = calibrate_probability(sr, sh, carrier, sm, 3, origin_cong_val)
            s_probs.append(sp)
    season_risks[s_name] = round(sum(s_probs) / len(s_probs) * 100)
```

Computes average delay risk for each season by running the model across 9 scenarios per season (3 months × 3 times of day). Gives users insight like "Winter has 35% delay rate on this route vs 18% in Spring."

---

### Section 7: /api/realtime-board Endpoint (Lines ~1102-1310)

Serves the Live Flights departure board. Either:
1. Fetches REAL flight data from AirLabs API (if key configured)
2. Generates realistic simulated flights (fallback)

For each flight, runs the full prediction pipeline and includes:
- Delay probability and risk level
- Estimated delay duration
- Primary delay reason
- Whether the flight is actually delayed (from live data)

---

## FRONTEND: Key Components

### PredictionPanel.js

**State Management:**
```javascript
const [form, setForm] = useState({
    carrier: 'NK', origin: 'ORD', dest: 'JFK',
    dep_hour: Math.min(23, now.getHours() + 2),  // Default: 2 hours from now
    day_of_week: (now.getDay() + 6) % 7,         // Convert JS Sunday=0 to Monday=0
    month: now.getMonth() + 1,                     // JS months are 0-indexed
});
```

**API Call:**
```javascript
const res = await fetch(`${API_BASE}/api/predict`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(form),
});
const data = await res.json();
setResult(data);
```

**Result Display:** Renders in this order:
1. Route header (ORD → JFK with plane animation)
2. Risk gauge (circular SVG with percentage)
3. Risk badge (LOW/MEDIUM/HIGH with color)
4. Delay estimate ("25-55 min")
5. Recommended action
6. Risk factors breakdown (fuel, utilization, fatigue, turnaround)
7. Delay reasons (categorized with impact levels)
8. Live weather (if available)
9. Cascade chain visualization
10. SHAP waterfall chart
11. Alternative suggestions
12. Route history with seasonal bar chart

### FlightBoard.js

**Auto-refresh every 30 seconds:**
```javascript
useEffect(() => {
    fetchFlights();
    const interval = setInterval(fetchFlights, 30000);
    return () => clearInterval(interval);  // Cleanup on unmount
}, [fetchFlights]);
```

**Live countdown timer:**
```javascript
useEffect(() => {
    const timer = setInterval(() => {
        setCountdown(prev => (prev > 0 ? prev - 1 : 30));
    }, 1000);
    return () => clearInterval(timer);
}, []);
```

---

## MODEL: Training Pipeline (train_model.py)

### Dataset
- **Source:** US DOT Bureau of Transportation Statistics (BTS), 2015
- **Size:** 5,819,079 flights → 457,144 used (sampled for training speed)
- **Target:** Binary classification — delayed >15 min = 1, on-time = 0
- **Delay rate:** 19.32% (imbalanced — most flights are on-time)

### Features (25 total)
| # | Feature | Type | Source |
|---|---------|------|--------|
| 1 | AIRLINE_ENC | Categorical | BTS carrier code |
| 2 | ORIGIN_ENC | Categorical | BTS origin airport |
| 3 | DEST_ENC | Categorical | BTS dest airport |
| 4 | DEP_HOUR | Numeric | Scheduled departure hour |
| 5 | DAY_OF_WEEK | Numeric | 1=Mon through 7=Sun |
| 6 | MONTH | Numeric | 1-12 |
| 7 | DISTANCE | Numeric | Route distance in miles |
| 8 | ORIGIN_CONGESTION | Numeric | Hub congestion score 0-1 |
| 9 | DEST_CONGESTION | Numeric | Destination congestion |
| 10 | PRIOR_LEG_DELAY | Numeric | Previous flight's delay (min) |
| 11 | TAXI_OUT | Numeric | Estimated taxi time (min) |
| 12 | IS_EVENING | Binary | dep_hour >= 18 |
| 13 | IS_WINTER | Binary | month in [12, 1, 2] |
| 14 | IS_SUMMER | Binary | month in [6, 7, 8] |
| 15 | IS_WEEKEND | Binary | day in [6, 7] |
| 16 | ROUTE_CONGESTION | Numeric | origin + dest congestion |
| 17 | DEP_HOUR_SIN | Numeric | sin(2π × hour/24) |
| 18 | DEP_HOUR_COS | Numeric | cos(2π × hour/24) |
| 19 | MONTH_SIN | Numeric | sin(2π × month/12) |
| 20 | MONTH_COS | Numeric | cos(2π × month/12) |
| 21 | FUEL_LOAD_FACTOR | Numeric | Normalized fuel weight |
| 22 | REFUEL_TIME_MIN | Numeric | Estimated refuel time |
| 23 | LEG_NUMBER_NORM | Numeric | Aircraft utilization (leg #) |
| 24 | CUMULATIVE_FATIGUE | Numeric | Total air time before this flight |
| 25 | TIME_SINCE_LAST | Numeric | Turnaround time (minutes) |

### Model: XGBoost Gradient Boosted Trees

```python
XGBClassifier(
    n_estimators=200,        # 200 decision trees
    max_depth=6,             # Each tree has max 6 levels
    learning_rate=0.1,       # Step size for gradient descent
    subsample=0.8,           # Use 80% of data per tree (prevents overfitting)
    colsample_bytree=0.8,   # Use 80% of features per tree
    scale_pos_weight=4.2,    # Upweight delayed class (handles imbalance)
    eval_metric='auc',       # Optimize for Area Under ROC Curve
)
```

**Why XGBoost?**
- Handles mixed feature types (numeric + encoded categorical)
- Built-in regularization (max_depth, subsample)
- Fast training (parallelized)
- Feature importance is interpretable
- Native SHAP support via pred_contribs

### Model Performance

| Metric | Value |
|--------|-------|
| Accuracy | 91.96% |
| AUC-ROC | 0.9053 |
| Precision | 92.88% |
| Recall | 63.23% |
| F1 Score | 0.7524 |

**Interpretation:**
- 92.88% precision = when we say "delayed", we're right 93% of the time
- 63.23% recall = we catch 63% of actual delays (conservative — misses some)
- AUC 0.9053 = excellent discrimination between delayed/on-time flights

### Feature Importance (Top 5)
1. PRIOR_LEG_DELAY: 0.807 (dominates — "was the inbound aircraft late?")
2. TAXI_OUT: 0.055 (ground operations time)
3. TIME_SINCE_LAST: 0.017 (turnaround time)
4. DEP_HOUR_SIN: 0.013 (time-of-day pattern)
5. LEG_NUMBER: 0.011 (aircraft utilization)

---

## DEPLOYMENT ARCHITECTURE

### Vercel (Production)
- **Frontend:** Static React build (HTML/CSS/JS)
- **API:** Lightweight Python serverless function
- Uses same calibration formula as full backend
- No XGBoost/sklearn dependencies (keeps under 500MB limit)
- URL: https://skypredict-ai.vercel.app

### Local Development
- **Frontend:** React dev server on port 3000
- **Backend:** Flask with full XGBoost model on port 5000
- Includes live weather (Open-Meteo) and flight data (AirLabs)

---

## KEY ALGORITHMS & TECHNIQUES

### 1. Scenario-Based Calibration
**Problem:** Model is too binary (80% feature importance on one variable).
**Solution:** Use BTS empirical statistics as base rate, model adjusts ±20%.
**Result:** Realistic predictions that match real-world delay patterns.

### 2. Cascade Propagation Simulation
**Concept:** One delayed flight causes a chain reaction.
**Implementation:** Simulate next 2 legs with accumulated delay, turnaround buffers, and crew timeout rules.

### 3. Cyclical Feature Encoding
**Problem:** Hour 23 and hour 0 are adjacent but numerically distant.
**Solution:** sin/cos transformation maps time to a circle.

### 4. XGBoost Native SHAP (pred_contribs)
**Why not SHAP library?** Incompatible with XGBoost 3.2+.
**Alternative:** XGBoost's built-in `predict(pred_contribs=True)` gives equivalent values directly from tree structure.

### 5. Graceful Degradation
- No weather API key? → App works without live weather
- No flight API key? → Generates realistic simulated flights
- No sklearn? → Uses DictEncoder + BoosterWrapper
- Vercel size limit? → Lightweight calibration-only API

---

## DATA PIPELINE

```
BTS 2015 CSV (5.7M flights)
    ↓ (filter: domestic only, remove cancellations)
457,144 flights
    ↓ (feature engineering: encode, compute congestion, cyclical)
25-feature matrix
    ↓ (80/20 train/test split)
XGBoost training (200 trees, depth 6)
    ↓ (save model + encoders + metrics)
Flask API loads at startup
    ↓ (user request → build features → predict → calibrate)
JSON response with probability, risk, reasons, alternatives
```

---

## API ENDPOINTS SUMMARY

| Endpoint | Method | Description |
|----------|--------|-------------|
| /api/predict | POST | Main prediction with SHAP, alternatives, route insights |
| /api/realtime-board | GET | Live departure board (12 flights) |
| /api/metrics | GET | Model performance metrics |
| /api/carriers | GET | Supported airline codes |
| /api/airports | GET | Supported airport codes with congestion |
| /api/batch-predict | POST | Predict delays for all flights from an airport |
| /api/propagation | GET | Cascade propagation analysis |
| /api/booking-advisor | POST | Multi-date booking recommendation |
| /api/weather/<airport> | GET | Live weather for an airport |
| /api/health | GET | Service health check |

---

## INTERVIEW TALKING POINTS

1. **"Why does prior_leg_delay dominate?"** — Because in reality, 50%+ of delays are caused by the aircraft's previous flight being late. The #1 delay cause in BTS data is "Late Aircraft" at avg 26 minutes.

2. **"Why not just use the raw model output?"** — The model is trained on binary labels (delayed/not) and becomes overconfident due to prior_leg_delay dominance. Calibration maps it to realistic probabilities that match BTS statistics.

3. **"How is this different from existing solutions?"** — Novel features (fuel load, aircraft utilization, cumulative fatigue), cascade simulation (predicts impact on downstream flights), crew timeout detection (FAA Part 117 rules), and SHAP explainability for every prediction.

4. **"What would you do with more time?"** — Real-time ADS-B integration for actual aircraft position, LSTM for temporal patterns across days, reinforcement learning for optimal rebooking decisions, and integration with airline OCC (Operations Control Center) systems.

5. **"How would an airline use this?"** — Ops control gets 2-3 hour advance warning → pre-position spare crew → proactively rebook passengers on backup flights → reduce passenger impact and compensation costs ($74.24 per hour per delayed passenger according to FAA).
