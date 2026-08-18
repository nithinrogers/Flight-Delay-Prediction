import React, { useState } from 'react';
import { motion } from 'framer-motion';
import API_BASE from '../config';
import './BookingAdvisor.css';

const US_AIRPORTS = [
  'ATL', 'ORD', 'DFW', 'DEN', 'LAX', 'JFK', 'SFO', 'SEA', 'LAS', 'MCO',
  'EWR', 'BOS', 'MIA', 'PHX', 'IAH', 'MSP', 'DTW', 'CLT', 'LGA', 'BWI'
];
const INDIA_AIRPORTS = [
  'DEL', 'BOM', 'BLR', 'HYD', 'MAA', 'CCU', 'GOI', 'PNQ', 'AMD', 'COK',
  'JAI', 'LKO', 'PAT', 'GAU', 'IXC', 'TRV', 'VNS', 'IXR', 'BBI', 'SXR', 'IXM'
];
const AIRPORT_NAMES = {
  'ATL': 'Atlanta', 'ORD': 'Chicago', 'DFW': 'Dallas', 'DEN': 'Denver',
  'LAX': 'Los Angeles', 'JFK': 'New York', 'SFO': 'San Francisco', 'SEA': 'Seattle',
  'LAS': 'Las Vegas', 'MCO': 'Orlando', 'EWR': 'Newark', 'BOS': 'Boston',
  'MIA': 'Miami', 'PHX': 'Phoenix', 'IAH': 'Houston', 'MSP': 'Minneapolis',
  'DTW': 'Detroit', 'CLT': 'Charlotte', 'LGA': 'LaGuardia', 'BWI': 'Baltimore',
  'DEL': 'New Delhi', 'BOM': 'Mumbai', 'BLR': 'Bangalore', 'HYD': 'Hyderabad',
  'MAA': 'Chennai', 'CCU': 'Kolkata', 'GOI': 'Goa', 'PNQ': 'Pune',
  'AMD': 'Ahmedabad', 'COK': 'Kochi', 'JAI': 'Jaipur', 'LKO': 'Lucknow',
  'PAT': 'Patna', 'GAU': 'Guwahati', 'IXC': 'Chandigarh', 'TRV': 'Trivandrum',
  'VNS': 'Varanasi', 'IXR': 'Ranchi', 'BBI': 'Bhubaneswar', 'SXR': 'Srinagar', 'IXM': 'Madurai'
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function BookingAdvisor() {
  const [region, setRegion] = useState('india');
  const [form, setForm] = useState({
    origin: 'DEL',
    dest: 'BOM',
    month: 12,
    preferred_time: 'any',
  });

  const [results, setResults] = useState(null);
  const [loading, setLoading] = useState(false);

  const airports = region === 'india' ? INDIA_AIRPORTS : US_AIRPORTS;

  const switchRegion = (r) => {
    setRegion(r);
    setResults(null);
    if (r === 'india') {
      setForm(prev => ({ ...prev, origin: 'DEL', dest: 'BOM' }));
    } else {
      setForm(prev => ({ ...prev, origin: 'JFK', dest: 'LAX' }));
    }
  };

  const handleChange = (field, value) => {
    setForm(prev => ({ ...prev, [field]: value }));
  };

  const analyze = async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/booking-advisor`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      setResults(data);
    } catch (err) {
      console.error(err);
    }
    setLoading(false);
  };

  return (
    <div className="booking-advisor">
      <div className="advisor-header">
        <h2 className="section-title">Pre-Booking Delay Advisor</h2>
        <p className="advisor-subtitle">
          Planning a trip months ahead? Find the best airline, day, and time slot to minimize delay risk on your route.
        </p>
      </div>

      <div className="advisor-grid">
        <div className="advisor-form card">
          <div className="region-toggle" style={{marginBottom: 14}}>
            <button className={region === 'india' ? 'active' : ''} onClick={() => switchRegion('india')}>India</button>
            <button className={region === 'us' ? 'active' : ''} onClick={() => switchRegion('us')}>US</button>
          </div>
          <h3>Your Trip</h3>

          <div className="advisor-form-grid">
            <div className="form-group">
              <label>From</label>
              <select value={form.origin} onChange={e => handleChange('origin', e.target.value)}>
                {airports.map(a => <option key={a} value={a}>{a} — {AIRPORT_NAMES[a]}</option>)}
              </select>
            </div>

            <div className="form-group">
              <label>To</label>
              <select value={form.dest} onChange={e => handleChange('dest', e.target.value)}>
                {airports.filter(a => a !== form.origin).map(a => (
                  <option key={a} value={a}>{a} — {AIRPORT_NAMES[a]}</option>
                ))}
              </select>
            </div>

            <div className="form-group">
              <label>Travel Month</label>
              <select value={form.month} onChange={e => handleChange('month', parseInt(e.target.value))}>
                {MONTHS.map((m, i) => <option key={i} value={i + 1}>{m}</option>)}
              </select>
            </div>

            <div className="form-group">
              <label>Time Preference</label>
              <select value={form.preferred_time} onChange={e => handleChange('preferred_time', e.target.value)}>
                <option value="any">Any Time (find best)</option>
                <option value="morning">Morning (5-11 AM)</option>
                <option value="afternoon">Afternoon (12-5 PM)</option>
                <option value="evening">Evening (6-11 PM)</option>
              </select>
            </div>
          </div>

          <button className="predict-btn" onClick={analyze} disabled={loading}>
            {loading ? 'Analyzing all options...' : 'Find Best Booking Options'}
          </button>
        </div>

        {results && (
          <motion.div
            className="advisor-results"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
          >
            {/* Best recommendation */}
            <div className="best-pick card">
              <div className="best-badge">BEST PICK</div>
              <h3>{results.best_option.carrier_name}</h3>
              <div className="best-details">
                <div className="best-stat">
                  <span className="best-value">{results.best_option.best_day}</span>
                  <span className="best-label">Best Day</span>
                </div>
                <div className="best-stat">
                  <span className="best-value">{results.best_option.best_time}</span>
                  <span className="best-label">Best Time</span>
                </div>
                <div className="best-stat">
                  <span className="best-value risk-low">{results.best_option.delay_risk}%</span>
                  <span className="best-label">Delay Risk</span>
                </div>
              </div>
              <p className="best-tip">{results.best_option.tip}</p>
            </div>

            {/* All carriers comparison */}
            <div className="carrier-comparison card">
              <h3>All Airlines on This Route — {MONTHS[form.month - 1]}</h3>
              <div className="comparison-table">
                <div className="comp-header">
                  <span>Airline</span>
                  <span>Best Day</span>
                  <span>Best Time</span>
                  <span>Delay Risk</span>
                  <span>Rating</span>
                </div>
                {results.carriers.map((c, i) => (
                  <motion.div
                    key={c.carrier}
                    className={`comp-row ${i === 0 ? 'top-pick' : ''}`}
                    initial={{ opacity: 0, x: -20 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: i * 0.05 }}
                  >
                    <span className="comp-carrier">
                      {i === 0 && <span className="crown">★</span>}
                      {c.carrier_name}
                    </span>
                    <span className="comp-day">{c.best_day}</span>
                    <span className="comp-time">{c.best_time}</span>
                    <span className={`comp-risk ${c.delay_risk < 20 ? 'low' : c.delay_risk < 33 ? 'med' : 'high'}`}>
                      {c.delay_risk}%
                    </span>
                    <span className="comp-rating">
                      {'★'.repeat(c.stars)}{'☆'.repeat(5 - c.stars)}
                    </span>
                  </motion.div>
                ))}
              </div>
            </div>

            {/* Time heatmap */}
            <div className="time-analysis card">
              <h3>Delay Risk by Day & Time — {form.origin} → {form.dest}</h3>
              <div className="heatmap">
                <div className="heatmap-header">
                  <span></span>
                  {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => (
                    <span key={d} className="heatmap-day">{d}</span>
                  ))}
                </div>
                {results.heatmap.map((row) => (
                  <div key={row.time_slot} className="heatmap-row">
                    <span className="heatmap-label">{row.time_slot}</span>
                    {row.days.map((val, i) => (
                      <div
                        key={i}
                        className="heatmap-cell"
                        style={{
                          background: `rgba(${val > 33 ? '239,68,68' : val > 20 ? '245,158,11' : '16,185,129'}, ${Math.max(0.15, val / 80)})`,
                        }}
                        title={`${DAYS[i]} ${row.time_slot}: ${val}% risk`}
                      >
                        {val}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </div>

            {/* Tips */}
            <div className="advisor-tips card">
              <h3>Smart Booking Tips for {MONTHS[form.month - 1]}</h3>
              <ul>
                {results.tips.map((tip, i) => (
                  <li key={i}>{tip}</li>
                ))}
              </ul>
            </div>
          </motion.div>
        )}
      </div>
    </div>
  );
}

export default BookingAdvisor;
