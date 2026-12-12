import React, { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { BsCheck, BsArrowLeft, BsArrowRight, BsImage } from 'react-icons/bs';
import api from '../lib/api';
import { Badge, Btn, toast } from '../components/ui';
import './pages.css';

const STEPS = ['Details', 'Category & condition', 'Pricing', 'Fulfillment', 'Review'];
const CATEGORIES = ['Luxury Watches', 'Cameras', 'Art', 'Jewellery', 'Furniture', 'Collectibles', 'Music', 'Books', 'Gaming', 'Electronics', 'Audio', 'Fashion', 'Sports', 'Comics', 'Lighting', 'Other'];
const CONDITIONS = ['Mint', 'Like new', 'Excellent', 'Very good', 'Good', 'Fair', 'For parts'];

const empty = {
  title: '', itemDetail: '', category: '', condition: '', location: '',
  startingPrice: '', currentBid: '', endTime: '', image: null, imagePreview: null,
  fulfillPickup: true, fulfillDelivery: false,
  pickupAddress: '', pickupInstructions: '',
  deliveryFee: '', deliveryNotes: '', estimatedDeliveryDays: '', deliveryRegions: ''
};

export default function CreateListing({ user }) {
  const [step, setStep] = useState(0);
  const [f, setF] = useState(empty);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));

  const validate = () => {
    const e = {};
    if (step === 0) {
      if (!f.title.trim()) e.title = 'Title is required';
      if (!f.itemDetail.trim() || f.itemDetail.trim().length < 20) e.itemDetail = 'Add a description (20+ characters)';
    }
    if (step === 1 && !f.category) e.category = 'Pick a category';
    if (step === 2) {
      const p = parseFloat(f.startingPrice);
      if (!p || p <= 0) e.startingPrice = 'Enter a starting price above $0';
      if (f.endTime && new Date(f.endTime) <= new Date()) e.endTime = 'End time must be in the future';
    }
    if (step === 3) {
      if (!f.fulfillPickup && !f.fulfillDelivery) e.fulfillment = 'Offer at least one fulfillment method';
      if (f.fulfillPickup && !f.pickupAddress.trim()) e.pickupAddress = 'Collection address is required for in-person pickup';
      if (f.fulfillDelivery && !f.deliveryNotes.trim()) e.deliveryNotes = 'Delivery terms are required to offer delivery';
      if (f.deliveryFee !== '' && (isNaN(parseFloat(f.deliveryFee)) || parseFloat(f.deliveryFee) < 0)) e.deliveryFee = 'Delivery fee must be $0 or more';
    }
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const next = () => { if (validate()) setStep((s) => Math.min(s + 1, STEPS.length - 1)); };
  const back = () => setStep((s) => Math.max(s - 1, 0));

  const onImage = (file) => {
    set('image', file);
    set('imagePreview', file ? URL.createObjectURL(file) : null);
  };

  const submit = async () => {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('title', f.title.trim());
      fd.append('itemDetail', f.itemDetail.trim());
      fd.append('startingPrice', f.startingPrice);
      if (f.currentBid) fd.append('currentBid', f.currentBid);
      if (f.endTime) fd.append('endTime', new Date(f.endTime).toISOString());
      fd.append('productDetails', JSON.stringify({ category: f.category, condition: f.condition, location: f.location, demo: false }));
      const methods = [f.fulfillPickup && 'pickup', f.fulfillDelivery && 'delivery'].filter(Boolean);
      fd.append('fulfillmentMethods', methods.join(','));
      if (f.fulfillPickup) {
        fd.append('pickupAddress', f.pickupAddress.trim());
        if (f.pickupInstructions.trim()) fd.append('pickupInstructions', f.pickupInstructions.trim());
      }
      if (f.fulfillDelivery) {
        if (f.deliveryFee !== '') fd.append('deliveryFee', f.deliveryFee);
        fd.append('deliveryNotes', f.deliveryNotes.trim());
        if (f.estimatedDeliveryDays) fd.append('estimatedDeliveryDays', f.estimatedDeliveryDays);
        if (f.deliveryRegions.trim()) fd.append('deliveryRegions', f.deliveryRegions.trim());
      }
      if (f.image) fd.append('image', f.image);
      const res = await api.post('/items', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      toast('Listing published');
      navigate(`/auction/${res.data.id}`);
    } catch (e) {
      toast(e.message || 'Failed to publish listing', 'error');
    } finally {
      setBusy(false);
    }
  };

  if (!user) {
    return (
      <div className="bq-page"><div className="bq-page__main"><div className="bq-container" style={{ paddingTop: 80 }}>
        <h1>Sell an item</h1>
        <p className="bq-lede" style={{ margin: '16px 0 28px' }}>Sign in to create a listing.</p>
        <Link to="/signin" className="bq-btn bq-btn--primary">Sign in</Link>
      </div></div></div>
    );
  }

  return (
    <div className="bq-page">
      <div className="bq-page__main">
        <div className="bq-container" style={{ maxWidth: 860 }}>
          <div className="bq-page-head">
            <div className="bq-eyebrow">Seller studio</div>
            <h1>New listing</h1>
            <p className="bq-lede">Five quick steps — your auction goes live on publish.</p>
          </div>

          {/* Stepper */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 40, flexWrap: 'wrap' }}>
            {STEPS.map((s, i) => (
              <div key={s} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className={`bq-badge ${i === step ? 'bq-badge--live' : i < step ? 'bq-badge--success' : ''}`}>
                  {i < step ? <BsCheck /> : i + 1} {s}
                </span>
                {i < STEPS.length - 1 && <span style={{ color: 'var(--bq-faint)' }}>→</span>}
              </div>
            ))}
          </div>

          <div className="bq-card" style={{ padding: '36px 40px' }}>
            {step === 0 && (
              <div style={{ display: 'grid', gap: 20 }}>
                <div className="bq-field">
                  <label className="bq-label" htmlFor="lt">Title *</label>
                  <input id="lt" className="bq-input" value={f.title} onChange={(e) => set('title', e.target.value)} placeholder="e.g. Rolex Submariner Date 16610 — Full Set" maxLength={140} />
                  {errors.title && <span className="bq-error-text">{errors.title}</span>}
                </div>
                <div className="bq-field">
                  <label className="bq-label" htmlFor="ld">Description *</label>
                  <textarea id="ld" className="bq-textarea" value={f.itemDetail} onChange={(e) => set('itemDetail', e.target.value)} placeholder="Condition, provenance, what's included, shipping notes…" />
                  {errors.itemDetail && <span className="bq-error-text">{errors.itemDetail}</span>}
                </div>
                <div className="bq-field">
                  <label className="bq-label" htmlFor="img">Photos</label>
                  <div style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap' }}>
                    {f.imagePreview ? (
                      <img src={f.imagePreview} alt="preview" style={{ width: 140, height: 105, objectFit: 'cover', borderRadius: 12, border: '1px solid var(--bq-border)' }} />
                    ) : (
                      <div style={{ width: 140, height: 105, borderRadius: 12, border: '1px dashed var(--bq-border)', display: 'grid', placeItems: 'center', color: 'var(--bq-faint)' }}><BsImage size={26} /></div>
                    )}
                    <div>
                      <input id="img" type="file" accept="image/*" onChange={(e) => onImage(e.target.files[0])} style={{ display: 'none' }} />
                      <label htmlFor="img" className="bq-btn bq-btn--ghost bq-btn--sm" style={{ cursor: 'pointer' }}>Choose image</label>
                      <p className="bq-hint" style={{ marginTop: 8 }}>JPG/PNG up to 10 MB. First image is the cover.</p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {step === 1 && (
              <div style={{ display: 'grid', gap: 20 }}>
                <div className="bq-field">
                  <label className="bq-label">Category *</label>
                  <div className="bq-chip-row">
                    {CATEGORIES.map((c) => (
                      <button key={c} type="button" className={`bq-chip ${f.category === c ? 'is-active' : ''}`} onClick={() => set('category', c)}>{c}</button>
                    ))}
                  </div>
                  {errors.category && <span className="bq-error-text">{errors.category}</span>}
                </div>
                <div className="bq-field">
                  <label className="bq-label" htmlFor="cond">Condition</label>
                  <select id="cond" className="bq-select" value={f.condition} onChange={(e) => set('condition', e.target.value)}>
                    <option value="">Select condition…</option>
                    {CONDITIONS.map((c) => <option key={c}>{c}</option>)}
                  </select>
                </div>
                <div className="bq-field">
                  <label className="bq-label" htmlFor="loc">Location / ships from</label>
                  <input id="loc" className="bq-input" value={f.location} onChange={(e) => set('location', e.target.value)} placeholder="e.g. Miami, FL" />
                </div>
              </div>
            )}

            {step === 2 && (
              <div style={{ display: 'grid', gap: 20 }}>
                <div className="bq-field">
                  <label className="bq-label" htmlFor="sp">Starting price (USD) *</label>
                  <input id="sp" className="bq-input" style={{ fontFamily: 'var(--bq-mono)' }} type="number" min="1" step="0.01" value={f.startingPrice} onChange={(e) => set('startingPrice', e.target.value)} placeholder="250.00" />
                  {errors.startingPrice && <span className="bq-error-text">{errors.startingPrice}</span>}
                </div>
                <div className="bq-field">
                  <label className="bq-label" htmlFor="et">Auction end (optional)</label>
                  <input id="et" className="bq-input" type="datetime-local" value={f.endTime} onChange={(e) => set('endTime', e.target.value)} />
                  <span className="bq-hint">Leave empty for an open-ended listing.</span>
                  {errors.endTime && <span className="bq-error-text">{errors.endTime}</span>}
                </div>
              </div>
            )}

            {step === 3 && (
              <div style={{ display: 'grid', gap: 20 }}>
                <div className="bq-field">
                  <label className="bq-label">How will the winner receive this item? *</label>
                  <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                    <button type="button" className={`bq-chip ${f.fulfillPickup ? 'is-active' : ''}`} onClick={() => set('fulfillPickup', !f.fulfillPickup)}>In-person collection</button>
                    <button type="button" className={`bq-chip ${f.fulfillDelivery ? 'is-active' : ''}`} onClick={() => set('fulfillDelivery', !f.fulfillDelivery)}>Seller-arranged delivery</button>
                  </div>
                  {errors.fulfillment && <span className="bq-error-text">{errors.fulfillment}</span>}
                  <p className="bq-hint" style={{ marginTop: 8 }}>Payment is always cash — collected in person or on delivery. Exact pickup details are shared only with the winning buyer.</p>
                </div>

                {f.fulfillPickup && (
                  <div style={{ display: 'grid', gap: 14, padding: 18, border: '1px solid var(--bq-border-soft)', borderRadius: 14 }}>
                    <div className="bq-field">
                      <label className="bq-label" htmlFor="pa">Collection address *</label>
                      <input id="pa" className="bq-input" value={f.pickupAddress} onChange={(e) => set('pickupAddress', e.target.value)} placeholder="e.g. 12 Harbour Lane, Suite 4, Miami FL" />
                      {errors.pickupAddress && <span className="bq-error-text">{errors.pickupAddress}</span>}
                    </div>
                    <div className="bq-field">
                      <label className="bq-label" htmlFor="pi">Collection instructions</label>
                      <input id="pi" className="bq-input" value={f.pickupInstructions} onChange={(e) => set('pickupInstructions', e.target.value)} placeholder="e.g. Call on arrival, ask for the vault desk" />
                    </div>
                  </div>
                )}

                {f.fulfillDelivery && (
                  <div style={{ display: 'grid', gap: 14, padding: 18, border: '1px solid var(--bq-border-soft)', borderRadius: 14 }}>
                    <div className="bq-field">
                      <label className="bq-label" htmlFor="dn">Delivery terms *</label>
                      <input id="dn" className="bq-input" value={f.deliveryNotes} onChange={(e) => set('deliveryNotes', e.target.value)} placeholder="e.g. Ships insured within the US; buyer pays cash to courier" />
                      {errors.deliveryNotes && <span className="bq-error-text">{errors.deliveryNotes}</span>}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
                      <div className="bq-field">
                        <label className="bq-label" htmlFor="df">Delivery fee (USD)</label>
                        <input id="df" className="bq-input" type="number" min="0" step="0.01" value={f.deliveryFee} onChange={(e) => set('deliveryFee', e.target.value)} placeholder="0.00" />
                        {errors.deliveryFee && <span className="bq-error-text">{errors.deliveryFee}</span>}
                      </div>
                      <div className="bq-field">
                        <label className="bq-label" htmlFor="ed">Est. days</label>
                        <input id="ed" className="bq-input" type="number" min="1" value={f.estimatedDeliveryDays} onChange={(e) => set('estimatedDeliveryDays', e.target.value)} placeholder="3" />
                      </div>
                      <div className="bq-field">
                        <label className="bq-label" htmlFor="dr">Regions</label>
                        <input id="dr" className="bq-input" value={f.deliveryRegions} onChange={(e) => set('deliveryRegions', e.target.value)} placeholder="US, CA" />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {step === 4 && (
              <div style={{ display: 'grid', gap: 20 }}>
                <div style={{ display: 'flex', gap: 20, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                  {f.imagePreview && <img src={f.imagePreview} alt="" style={{ width: 160, height: 120, objectFit: 'cover', borderRadius: 14 }} />}
                  <div style={{ flex: 1, minWidth: 240 }}>
                    <Badge tone="gold">Review</Badge>
                    <h3 style={{ margin: '12px 0 6px' }}>{f.title}</h3>
                    <p className="bq-lede" style={{ fontSize: '0.9rem' }}>{f.itemDetail.slice(0, 180)}{f.itemDetail.length > 180 ? '…' : ''}</p>
                    <dl className="bq-kv" style={{ marginTop: 16 }}>
                      <dt>Category</dt><dd>{f.category}</dd>
                      {f.condition && <><dt>Condition</dt><dd>{f.condition}</dd></>}
                      <dt>Start</dt><dd className="bq-mono">${f.startingPrice}</dd>
                      {f.endTime && <><dt>Ends</dt><dd>{new Date(f.endTime).toLocaleString()}</dd></>}
                      <dt>Fulfillment</dt><dd>{[f.fulfillPickup && 'Collection', f.fulfillDelivery && 'Delivery'].filter(Boolean).join(' + ')}</dd>
                      {f.fulfillDelivery && f.deliveryFee !== '' && <><dt>Delivery fee</dt><dd className="bq-mono">${f.deliveryFee}</dd></>}
                    </dl>
                  </div>
                </div>
                <p className="bq-hint">By publishing you confirm you own this item and agree to the <Link to="/terms" style={{ color: 'var(--bq-lime)' }}>Terms</Link>.</p>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 28, gap: 14 }}>
            <Btn variant="ghost" onClick={back} disabled={step === 0}><BsArrowLeft /> Back</Btn>
            {step < STEPS.length - 1 ? (
              <Btn variant="primary" onClick={next}>Continue <BsArrowRight /></Btn>
            ) : (
              <Btn variant="primary" onClick={submit} disabled={busy}>{busy ? 'Publishing…' : 'Publish auction'}</Btn>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
