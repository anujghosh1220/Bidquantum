import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { LOGO_W, LOGO_H, SYMBOL_VIEW, LETTER_PATHS, LIME as LIME_PARTS } from './brand/logoData';
import './brand/brand.css';

// Central brand asset paths — single source of truth.
export const LOGO_SVG = '/assets/brand/bidquantum-logo.svg';
export const LOGO_PNG = '/assets/brand/bidquantum-logo.png';
export const SYMBOL_SVG = '/assets/brand/bidquantum-symbol.svg';
export const LOGO_ANIMATED_SVG = '/assets/brand/bidquantum-logo-animated.svg';

const IVORY = '#FFFFFF';
const LIME = '#C7F36B';
const LIME_BRIGHT = '#D9FF88';

function LimeEmblem({ animated = false }) {
  return (
    <g className={animated ? 'bqmark-lime' : undefined}>
      <path className="bqmark-q" d={LIME_PARTS.q} fill={LIME} />
      <path className="bqmark-orbit" d={LIME_PARTS.orbit} fill={LIME} />
      <path className="bqmark-swoosh" d={LIME_PARTS.swoosh} fill={LIME} />
      <path className="bqmark-sparkle" d={LIME_PARTS.sparkle} fill={LIME_BRIGHT} />
      <path className="bqmark-dot" d={LIME_PARTS.dot} fill={LIME} />
    </g>
  );
}

/**
 * Official BidQuantum logo — crisp inline SVG vector, no network dependency.
 * `animated` adds the intro choreography classes (see brand.css).
 */
export function LogoMark({ className = '', style, symbolOnly = false, animated = false }) {
  if (symbolOnly) {
    return (
      <svg
        className={className}
        style={style}
        viewBox={SYMBOL_VIEW}
        role="img"
        aria-label="BidQuantum"
        xmlns="http://www.w3.org/2000/svg"
      >
        <path className="bqmark-q" d={LIME_PARTS.q} fill={LIME} />
        <path className="bqmark-orbit" d={LIME_PARTS.orbit} fill={LIME} />
        <path className="bqmark-swoosh" d={LIME_PARTS.swoosh} fill={LIME} />
        <path className="bqmark-sparkle" d={LIME_PARTS.sparkle} fill={LIME_BRIGHT} />
      </svg>
    );
  }
  return (
    <svg
      className={['bqmark', animated ? 'bqmark--animated' : '', className].filter(Boolean).join(' ')}
      style={style}
      viewBox={`0 0 ${LOGO_W} ${LOGO_H}`}
      role="img"
      aria-label="BidQuantum"
      xmlns="http://www.w3.org/2000/svg"
    >
      {LETTER_PATHS.map((d, i) => (
        <path key={i} className="bqmark-letter" style={animated ? { animationDelay: `${0.05 + i * 0.055}s` } : undefined} d={d} fill={IVORY} />
      ))}
      <LimeEmblem animated={animated} />
    </svg>
  );
}

/**
 * <Logo> — drop-in brand lockup used across nav/footer/auth.
 * `variant`: 'img' (default, SVG file w/ PNG+text fallback),
 *           'mark' (inline vector, enables CSS animation hooks).
 */
export function Logo({ to = '/', size = 'md', className = '', style, variant = 'img', ...rest }) {
  const [stage, setStage] = useState('svg'); // 'svg' | 'png' | 'text'
  const cls = ['bq-logo', `bq-logo--${size}`, className].filter(Boolean).join(' ');

  let content;
  if (variant === 'mark') {
    content = <LogoMark className="bq-logo__art" />;
  } else if (stage === 'svg') {
    content = <img src={LOGO_SVG} alt="BidQuantum" onError={() => setStage('png')} draggable="false" />;
  } else if (stage === 'png') {
    content = <img src={LOGO_PNG} alt="BidQuantum" onError={() => setStage('text')} draggable="false" />;
  } else {
    content = (
      <>
        <span className="bq-logo__mark" aria-hidden>B</span>
        <span className="bq-logo__word">BID<span>QUANTUM</span></span>
      </>
    );
  }

  return (
    <Link to={to} className={cls} style={style} aria-label="BidQuantum — home" {...rest}>
      {content}
    </Link>
  );
}

export default Logo;
