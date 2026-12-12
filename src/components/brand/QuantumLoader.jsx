import React from 'react';
import { LogoMark } from '../Brand';
import './brand.css';

/** Quantum Loader — standalone orbital-Q loading animation. */
export default function QuantumLoader({ size = 88, label = 'Loading' }) {
  return (
    <div role="status" aria-label={label} style={{ display: 'grid', placeItems: 'center' }}>
      <LogoMark symbolOnly className="bq-quantum-loader" style={{ width: size }} />
    </div>
  );
}
