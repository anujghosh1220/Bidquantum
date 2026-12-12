const express = require('express');
const multer = require('multer');
const Item = require('../models/Item');
const { verifyToken, requireAdmin } = require('../middleware/auth');
const { BUCKETS, validateFile, objectName, uploadBuffer } = require('../lib/storage');
const realtime = require('../lib/realtime');

const router = express.Router();

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const badId = (res) => res.status(404).json({ message: 'Item not found' });

const canManageItem = (item, req) =>
  req.user && (req.user.isAdmin || item.sellerId === req.user.id || item.seller_id === req.user.id);

// Fulfillment config: normalize + validate seller delivery/collection terms.
// `existing` supplies the stored values for partial (PATCH) updates so a
// method change is validated against the effective merged configuration.
// Returns { error } or { fields } mapped to item columns.
const fulfillmentFields = (body, existing = {}) => {
  const out = {};
  const has = (k) => body[k] !== undefined;

  if (has('fulfillmentMethods') || has('fulfillment_methods')) {
    const raw = body.fulfillmentMethods ?? body.fulfillment_methods;
    const list = Array.isArray(raw) ? raw : String(raw || '').split(',');
    const methods = [...new Set(list.map((m) => String(m).trim()).filter(Boolean))];
    if (!methods.length || methods.some((m) => !['pickup', 'delivery'].includes(m))) {
      return { error: 'fulfillmentMethods must contain only "pickup" and/or "delivery"' };
    }
    out.fulfillment_methods = methods;
  }
  const effectiveMethods = out.fulfillment_methods || existing.methods || ['pickup'];

  const str = (k, col) => { if (has(k)) out[col] = body[k] == null ? null : String(body[k]).trim() || null; };
  str('pickupAddress', 'pickup_address');
  str('pickupInstructions', 'pickup_instructions');
  str('deliveryNotes', 'delivery_notes');
  if (has('deliveryFee') || has('delivery_fee')) {
    const fee = parseFloat(body.deliveryFee ?? body.delivery_fee);
    if (isNaN(fee) || fee < 0) return { error: 'deliveryFee must be a non-negative number' };
    out.delivery_fee = fee;
  }
  if (has('estimatedDeliveryDays') || has('estimated_delivery_days')) {
    const d = parseInt(body.estimatedDeliveryDays ?? body.estimated_delivery_days, 10);
    if (isNaN(d) || d <= 0) return { error: 'estimatedDeliveryDays must be a positive integer' };
    out.estimated_delivery_days = d;
  }
  if (has('deliveryRegions') || has('delivery_regions')) {
    const raw = body.deliveryRegions ?? body.delivery_regions;
    out.delivery_regions = Array.isArray(raw) ? raw.map(String) : String(raw || '').split(',').map((s) => s.trim()).filter(Boolean);
  }

  // Delivery may not be offered without delivery terms — checked against
  // the EFFECTIVE merged state (new input or already-stored notes).
  if (effectiveMethods.includes('delivery')) {
    const notes = out.delivery_notes !== undefined ? out.delivery_notes : existing.deliveryNotes;
    if (!notes || !String(notes).trim()) {
      return { error: 'deliveryNotes (delivery terms) are required to offer delivery' };
    }
  }
  return { fields: out };
};

// GET /api/items
router.get('/', async (req, res) => {
  try {
    const items = await Item.findAll();
    res.json(items);
  } catch (error) {
    console.error('Get items error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/items/search?q=
router.get('/search', async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q) return res.json([]);
    res.json(await Item.search(q));
  } catch (error) {
    console.error('Search items error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/items/:id
router.get('/:id', async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.id)) return badId(res);
    const item = await Item.findById(req.params.id);
    if (!item) return res.status(404).json({ message: 'Item not found' });
    res.json(item);
  } catch (error) {
    console.error('Get item error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/items — create listing (image -> object storage)
// Accepts both JSON and multipart/form-data (field "image").
const createItem = async (req, res) => {
  try {
    const {
      title, sellerName, itemDetail, itemDetailText,
      currentBid, startingPrice, previousBid, productDetails,
      predictedStartingPrice, hearts, listDate, endTime, status
    } = req.body;

    if (!title || !title.trim()) {
      return res.status(400).json({ message: 'Title is required' });
    }

    const ff = fulfillmentFields(req.body);
    if (ff.error) return res.status(400).json({ message: ff.error });

    let imageUrl = null;
    if (req.file) {
      const check = validateFile(req.file);
      if (!check.ok) return res.status(400).json({ message: check.error });
      const name = objectName(`item-${req.user.id}`, req.file.originalname, req.file.mimetype);
      const uploaded = await uploadBuffer(BUCKETS.ITEM_IMAGES, name, req.file.buffer, req.file.mimetype);
      imageUrl = uploaded.publicUrl;
    } else if (req.body.imageUrl || req.body.image) {
      imageUrl = req.body.imageUrl || req.body.image;
    }

    const item = await Item.create({
      title: title.trim(),
      sellerName: sellerName || req.user.username,
      itemDetail: itemDetail || itemDetailText || '',
      currentBid: currentBid !== undefined ? parseFloat(currentBid) : 0,
      startingPrice: startingPrice !== undefined && startingPrice !== '' ? parseFloat(startingPrice) : null,
      previousBid: previousBid !== undefined && previousBid !== '' ? parseFloat(previousBid) : null,
      productDetails: productDetails || '',
      predictedStartingPrice: predictedStartingPrice !== undefined && predictedStartingPrice !== ''
        ? parseFloat(predictedStartingPrice) : null,
      hearts: hearts !== undefined ? parseInt(hearts, 10) || 0 : 0,
      image: imageUrl,
      sellerId: req.user.id,
      listDate: listDate || undefined,
      endTime: endTime || null,
      // Only admins may create non-active listings; everyone else gets
      // 'active' regardless of what the client sends.
      status: req.user.isAdmin ? (status || 'active') : 'active',
      // ff.fields is keyed by column name; Item.create takes camelCase.
      fulfillmentMethods: ff.fields.fulfillment_methods,
      pickupAddress: ff.fields.pickup_address,
      pickupInstructions: ff.fields.pickup_instructions,
      deliveryFee: ff.fields.delivery_fee,
      deliveryNotes: ff.fields.delivery_notes,
      estimatedDeliveryDays: ff.fields.estimated_delivery_days,
      deliveryRegions: ff.fields.delivery_regions
    });

    realtime.publishItemUpdate(item, { action: 'created' }).catch(() => {});
    res.status(201).json(item);
  } catch (error) {
    console.error('Create item error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

router.post('/', verifyToken, imageUpload.single('image'), createItem);
// Legacy alias used by the old admin UI
router.post('/add', verifyToken, imageUpload.single('image'), createItem);

// PATCH /api/items/:id — owner/admin only (status, hearts, fields)
router.patch('/:id', verifyToken, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.id)) return badId(res);
    const item = await Item.findById(req.params.id);
    if (!item) return res.status(404).json({ message: 'Item not found' });
    if (!canManageItem(item, req)) {
      return res.status(403).json({ message: 'You can only modify your own listings' });
    }

    // Seller-editable fields only. Bid-engine state (current_bid,
    // previous_bid, winner_id) is owned by place_bid()/close_due_auctions()
    // and must never be writable through this endpoint.
    const ff = fulfillmentFields(req.body, {
      methods: item.fulfillmentMethods || item.availableMethods,
      deliveryNotes: item.deliveryNotes
    });
    if (ff.error) return res.status(400).json({ message: ff.error });

    const row = { ...ff.fields };
    const bodyMap = {
      title: 'title',
      sellerName: 'seller_name',
      itemDetail: 'item_detail',
      hearts: 'hearts',
      productDetails: 'product_details',
      predictedStartingPrice: 'predicted_starting_price',
      imageUrl: 'image_url',
      image: 'image_url',
      endTime: 'end_time'
    };
    for (const [key, col] of Object.entries(bodyMap)) {
      if (req.body[key] !== undefined) row[col] = req.body[key];
    }

    const updated = await Item.updateFields(req.params.id, row);
    realtime.publishItemUpdate(updated || item, { action: 'updated' }).catch(() => {});
    res.json(updated || item);
  } catch (error) {
    console.error('Update item error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// DELETE /api/items/:id — owner or admin
router.delete('/:id', verifyToken, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.id)) return badId(res);
    const item = await Item.findById(req.params.id);
    if (!item) return res.status(404).json({ message: 'Item not found' });
    if (!canManageItem(item, req)) {
      return res.status(403).json({ message: 'You can only delete your own listings' });
    }
    await Item.delete(req.params.id);
    realtime.publishItemUpdate({ id: req.params.id, sellerId: item.sellerId }, { action: 'deleted' }).catch(() => {});
    res.json({ message: 'Item deleted successfully' });
  } catch (error) {
    console.error('Delete item error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
