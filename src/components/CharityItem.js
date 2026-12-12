import React from 'react';
import { Navigate } from 'react-router-dom';

// Legacy route — charity items live under /charity now.
export default function CharityItem() {
  return <Navigate to="/charity" replace />;
}
