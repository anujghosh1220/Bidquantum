import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import api from '../lib/api';
import { Badge, Btn } from './ui';
import '../pages/pages.css';

const UserVerification = ({ user, onVerificationComplete }) => {
  const [verificationStatus, setVerificationStatus] = useState('none');
  const [loading, setLoading] = useState(false);
  const [formData, setFormData] = useState({
    fullName: '',
    dateOfBirth: '',
    address: '',
    city: '',
    state: '',
    zipCode: '',
    country: '',
    idType: 'passport',
    idNumber: '',
    phoneNumber: '',
    documents: []
  });
  const [uploadProgress, setUploadProgress] = useState(0);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    if (user) {
      fetchVerificationStatus();
      setFormData(prev => ({
        ...prev,
        fullName: user.username || '',
        email: user.email || ''
      }));
    }
  }, [user]);

  const fetchVerificationStatus = async () => {
    try {
      const response = await api.get(`/users/${user.id}/verification-status`);
      setVerificationStatus(response.data.status || 'none');
    } catch (error) {
      console.error('Error fetching verification status:', error);
    }
  };

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));
  };

  const handleFileUpload = async (files) => {
    const uploadedFiles = [];

    for (let file of files) {
      const formDataUpload = new FormData();
      formDataUpload.append('document', file);
      formDataUpload.append('userId', user.id);
      formDataUpload.append('documentType', 'verification');

      try {
        const response = await api.post('/upload/verification-document', formDataUpload, {
          headers: { 'Content-Type': 'multipart/form-data' },
          onUploadProgress: (progressEvent) => {
            const progress = Math.round((progressEvent.loaded * 100) / progressEvent.total);
            setUploadProgress(progress);
          }
        });

        uploadedFiles.push({
          name: file.name,
          url: response.data.url,
          type: file.type
        });
      } catch (error) {
        console.error('Error uploading file:', error);
        setError('Failed to upload document');
      }
    }

    setFormData(prev => ({
      ...prev,
      documents: [...prev.documents, ...uploadedFiles]
    }));
    setUploadProgress(0);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setSuccess('');

    try {
      const response = await api.post(`/users/${user.id}/verify`, {
        ...formData,
        // Send document object paths (private bucket), not public URLs
        documents: formData.documents.map(d => ({ name: d.name, path: d.url, type: d.type }))
      });

      if (response.data.success) {
        setSuccess('Verification submitted successfully! We will review your documents within 24-48 hours.');
        setVerificationStatus('pending');

        if (onVerificationComplete) {
          onVerificationComplete(response.data);
        }
      }
    } catch (error) {
      setError(error.message || 'Verification submission failed');
    } finally {
      setLoading(false);
    }
  };

  const statusBadge = () => {
    switch (verificationStatus) {
      case 'verified': return <Badge tone="success">Verified</Badge>;
      case 'pending': return <Badge tone="warning">Pending review</Badge>;
      case 'rejected': return <Badge tone="danger">Not verified</Badge>;
      default: return <Badge>Unverified</Badge>;
    }
  };

  if (!user) {
    return (
      <div className="bq-page">
        <div className="bq-page__main">
          <div className="bq-container">
            <div className="bq-card bq-verify">
              <h2>Sign in required</h2>
              <p className="bq-lede">Please sign in to verify your account.</p>
              <Link to="/signin" className="bq-btn bq-btn--primary">Sign in</Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="bq-page">
      <div className="bq-page__main">
        <div className="bq-container">
          <div className="bq-page-head">
            <div className="bq-eyebrow">Trust &amp; safety</div>
            <h1>Account verification</h1>
            <p className="bq-lede">
              Verified collectors and sellers gain higher trust scores, faster payouts and access to premium auctions.
            </p>
            <div style={{ marginTop: 14 }}>{statusBadge()}</div>
          </div>

          {verificationStatus === 'verified' ? (
            <div className="bq-card bq-verify__success">
              <div className="bq-verify__success-icon">✓</div>
              <h2>Your account is verified</h2>
              <p className="bq-lede">You have full access to all platform features including bidding, selling, and premium features.</p>
            </div>
          ) : verificationStatus === 'pending' ? (
            <div className="bq-card bq-verify">
              <h2>Verification in review</h2>
              <p className="bq-lede">
                Your documents are being reviewed. This usually takes 24–48 hours — we'll update your status here.
              </p>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="bq-card bq-verify">
              <div className="bq-verify__info">
                <h3>Why verify your account?</h3>
                <ul>
                  <li>Increased trust and credibility</li>
                  <li>Higher bidding limits</li>
                  <li>Access to premium features</li>
                  <li>Faster payment processing</li>
                  <li>Reduced platform fees</li>
                </ul>
              </div>

              <section className="bq-verify__section">
                <h3>Personal information</h3>
                <div className="bq-verify__grid">
                  <div className="bq-field">
                    <label className="bq-label" htmlFor="v-fullName">Full legal name *</label>
                    <input id="v-fullName" className="bq-input" type="text" name="fullName" value={formData.fullName} onChange={handleInputChange} required />
                  </div>
                  <div className="bq-field">
                    <label className="bq-label" htmlFor="v-dob">Date of birth *</label>
                    <input id="v-dob" className="bq-input" type="date" name="dateOfBirth" value={formData.dateOfBirth} onChange={handleInputChange} required />
                  </div>
                </div>
              </section>

              <section className="bq-verify__section">
                <h3>Address</h3>
                <div className="bq-field">
                  <label className="bq-label" htmlFor="v-addr">Street address *</label>
                  <input id="v-addr" className="bq-input" type="text" name="address" value={formData.address} onChange={handleInputChange} required />
                </div>
                <div className="bq-verify__grid bq-verify__grid--4">
                  <div className="bq-field">
                    <label className="bq-label" htmlFor="v-city">City *</label>
                    <input id="v-city" className="bq-input" type="text" name="city" value={formData.city} onChange={handleInputChange} required />
                  </div>
                  <div className="bq-field">
                    <label className="bq-label" htmlFor="v-state">State / province *</label>
                    <input id="v-state" className="bq-input" type="text" name="state" value={formData.state} onChange={handleInputChange} required />
                  </div>
                  <div className="bq-field">
                    <label className="bq-label" htmlFor="v-zip">ZIP / postal code *</label>
                    <input id="v-zip" className="bq-input" type="text" name="zipCode" value={formData.zipCode} onChange={handleInputChange} required />
                  </div>
                  <div className="bq-field">
                    <label className="bq-label" htmlFor="v-country">Country *</label>
                    <select id="v-country" className="bq-select" name="country" value={formData.country} onChange={handleInputChange} required>
                      <option value="">Select country</option>
                      <option value="US">United States</option>
                      <option value="CA">Canada</option>
                      <option value="UK">United Kingdom</option>
                      <option value="AU">Australia</option>
                    </select>
                  </div>
                </div>
              </section>

              <section className="bq-verify__section">
                <h3>Identification</h3>
                <div className="bq-verify__grid">
                  <div className="bq-field">
                    <label className="bq-label" htmlFor="v-idtype">ID type *</label>
                    <select id="v-idtype" className="bq-select" name="idType" value={formData.idType} onChange={handleInputChange} required>
                      <option value="passport">Passport</option>
                      <option value="driver_license">Driver's license</option>
                      <option value="national_id">National ID card</option>
                    </select>
                  </div>
                  <div className="bq-field">
                    <label className="bq-label" htmlFor="v-idnum">ID number *</label>
                    <input id="v-idnum" className="bq-input" type="text" name="idNumber" value={formData.idNumber} onChange={handleInputChange} required />
                  </div>
                </div>
              </section>

              <section className="bq-verify__section">
                <h3>Contact</h3>
                <div className="bq-field">
                  <label className="bq-label" htmlFor="v-phone">Phone number *</label>
                  <input id="v-phone" className="bq-input" type="tel" name="phoneNumber" value={formData.phoneNumber} onChange={handleInputChange} required />
                </div>
              </section>

              <section className="bq-verify__section">
                <h3>Document upload</h3>
                <div className="bq-verify__upload">
                  <input
                    type="file"
                    id="document-upload"
                    multiple
                    accept="image/*,.pdf"
                    onChange={(e) => handleFileUpload(e.target.files)}
                    style={{ display: 'none' }}
                  />
                  <label htmlFor="document-upload" className="bq-verify__dropzone">
                    <span className="bq-verify__dropzone-icon">↑</span>
                    <span>
                      <strong>Click to upload documents</strong>
                      <small>Images (JPG, PNG) and PDF files</small>
                    </span>
                  </label>
                </div>

                {uploadProgress > 0 && (
                  <div className="bq-verify__progress">
                    <div className="bq-verify__progress-bar"><div style={{ width: `${uploadProgress}%` }} /></div>
                    <span>{uploadProgress}% uploaded</span>
                  </div>
                )}

                {formData.documents.length > 0 && (
                  <div className="bq-verify__docs">
                    <h4>Uploaded documents</h4>
                    <ul>
                      {formData.documents.map((doc, index) => (
                        <li key={index}>
                          <span>{doc.name}</span>
                          <Badge tone="success">Uploaded</Badge>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>

              {error && <div className="bq-alert bq-alert--error">{error}</div>}
              {success && <div className="bq-alert bq-alert--success">{success}</div>}

              <div style={{ display: 'flex', justifyContent: 'center', marginTop: 8 }}>
                <Btn type="submit" disabled={loading || formData.documents.length === 0}>
                  {loading ? 'Submitting…' : 'Submit verification'}
                </Btn>
              </div>

              <p className="bq-verify__notice">
                <strong>Privacy notice:</strong> your information is encrypted and securely stored.
                We only use it for identity verification and never share it with third parties without your consent.
              </p>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};

export default UserVerification;
