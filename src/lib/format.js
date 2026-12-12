export const fmtPrice = (v) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0
  }).format(Number(v) || 0);

export const fmtDate = (v) =>
  v ? new Date(v).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';

export const fmtDateTime = (v) =>
  v ? new Date(v).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';

export const timeAgo = (v) => {
  if (!v) return '';
  const s = Math.max(0, (Date.now() - new Date(v).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return fmtDate(v);
};

export const parseDetails = (productDetails) => {
  if (!productDetails) return {};
  try {
    const d = JSON.parse(productDetails);
    return d && typeof d === 'object' ? d : {};
  } catch {
    return {};
  }
};

export const categoryOf = (item) => parseDetails(item?.productDetails).category || 'Collectibles';

export const statusOf = (item) => (item?.status || 'active').toLowerCase();

export const isLive = (item) =>
  statusOf(item) === 'active' && (!item?.endTime || new Date(item.endTime) > new Date());

export const isEndingSoon = (item, hours = 24) =>
  isLive(item) && item?.endTime && new Date(item.endTime) - Date.now() < hours * 3600e3;

export const minNextBid = (item) => {
  const cur = Number(item?.currentBid) || Number(item?.startingPrice) || 0;
  const inc = Math.max(1, Math.round(cur * 0.05 * 100) / 100);
  return Math.round((cur + inc) * 100) / 100;
};
