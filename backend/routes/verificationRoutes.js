const express = require('express');
const router = express.Router();
const multer = require('multer');
const { query, transaction } = require('../config/db');
const { verifyToken, requireAdmin, requireSelfOrAdmin } = require('../middleware/auth');
const { BUCKETS, validateFile, objectName, uploadBuffer } = require('../lib/storage');

const docUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }
});

const canAccessUser = requireSelfOrAdmin('userId');

// All verification endpoints require authentication.
router.use(verifyToken);

// GET /api/users/:userId/verification-status
router.get('/users/:userId/verification-status', canAccessUser, async (req, res) => {
  try {
    const rows = await query(
      `select status, submitted_at, reviewed_at, rejection_reason
       from public.user_verification
       where user_id = $1
       order by submitted_at desc limit 1`,
      [req.params.userId]
    );
    const data = rows[0];
    if (!data) return res.json({ status: 'none' });
    res.json({
      status: data.status,
      submittedAt: data.submitted_at,
      reviewedAt: data.reviewed_at,
      rejectionReason: data.rejection_reason
    });
  } catch (error) {
    console.error('Error fetching verification status:', error);
    res.status(500).json({ message: 'Failed to fetch verification status' });
  }
});

// GET /api/users/:userId/verification-details
router.get('/users/:userId/verification-details', canAccessUser, async (req, res) => {
  try {
    const rows = await query(
      `select * from public.user_verification
       where user_id = $1 order by submitted_at desc limit 1`,
      [req.params.userId]
    );
    if (!rows[0]) return res.json({ message: 'No verification found' });
    res.json(rows[0]);
  } catch (error) {
    console.error('Error fetching verification details:', error);
    res.status(500).json({ message: 'Failed to fetch verification details' });
  }
});

// POST /api/users/:userId/verify — multipart with up to 5 documents
router.post('/users/:userId/verify', canAccessUser, docUpload.array('documents', 5), async (req, res) => {
  try {
    const { userId } = req.params;
    const {
      fullName, dateOfBirth, address, city, state, zipCode, country,
      idType, idNumber, phoneNumber
    } = req.body;

    if (!fullName || !dateOfBirth || !address || !city || !state || !zipCode || !country || !idType || !idNumber || !phoneNumber) {
      return res.status(400).json({ message: 'All required fields must be provided' });
    }

    const existing = await query(
      `select id from public.user_verification
       where user_id = $1 and status in ('pending','approved') limit 1`,
      [userId]
    );
    if (existing.length) {
      return res.status(400).json({ message: 'You already have a verification application in progress or verified' });
    }

    // Upload documents to PRIVATE object storage.
    // Also accepts pre-uploaded object paths via body.documents (JSON flow).
    const docPaths = [];
    const docRecords = [];
    for (const file of req.files || []) {
      const check = validateFile(file, { imagesOnly: false });
      if (!check.ok) {
        return res.status(400).json({ message: `${file.originalname}: ${check.error}` });
      }
      const name = `${userId}/${objectName('doc', file.originalname, file.mimetype)}`;
      await uploadBuffer(BUCKETS.VERIFICATION_DOCS, name, file.buffer, file.mimetype, { public: false });
      docPaths.push(name);
      docRecords.push({
        user_id: userId,
        filename: name.split('/').pop(),
        original_name: file.originalname,
        file_path: name,
        file_size: file.size,
        mime_type: file.mimetype
      });
    }

    const providedDocs = Array.isArray(req.body.documents) ? req.body.documents : [];
    for (const doc of providedDocs) {
      const p = doc.path || doc.url;
      if (typeof p === 'string' && p.startsWith(`${userId}/`)) {
        docPaths.push(p);
        docRecords.push({
          user_id: userId,
          filename: p.split('/').pop(),
          original_name: doc.name || p.split('/').pop(),
          file_path: p,
          file_size: doc.size || null,
          mime_type: doc.type || null
        });
      }
    }

    const verification = await transaction(async (client) => {
      const v = await client.query(
        `insert into public.user_verification
           (user_id, full_name, date_of_birth, address, city, state, zip_code,
            country, id_type, id_number, phone_number, documents, status)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'pending')
         returning *`,
        [userId, fullName, dateOfBirth, address, city, state, zipCode,
         country, idType, idNumber, phoneNumber, JSON.stringify(docPaths)]
      );
      const row = v.rows[0];

      for (const d of docRecords) {
        await client.query(
          `insert into public.verification_documents
             (verification_id, user_id, filename, original_name, file_path, file_size, mime_type)
           values ($1,$2,$3,$4,$5,$6,$7)`,
          [row.id, d.user_id, d.filename, d.original_name, d.file_path, d.file_size, d.mime_type]
        );
      }

      await client.query(
        `update public.profiles set verification_status = 'pending' where id = $1`,
        [userId]
      );
      await client.query(
        `insert into public.verification_logs
           (verification_id, user_id, action, description, performed_by)
         values ($1,$2,'submitted','Verification application submitted',$2)`,
        [row.id, userId]
      );
      return row;
    });

    res.json({ success: true, message: 'Verification submitted successfully', status: 'pending' });
  } catch (error) {
    console.error('Error submitting verification:', error);
    res.status(500).json({ message: 'Failed to submit verification' });
  }
});

// POST /api/upload/verification-document — single doc upload (drag & drop)
router.post('/upload/verification-document', docUpload.single('document'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ message: 'No file uploaded' });
    const check = validateFile(req.file, { imagesOnly: false });
    if (!check.ok) return res.status(400).json({ message: check.error });

    const name = `${req.user.id}/${objectName('doc', req.file.originalname, req.file.mimetype)}`;
    await uploadBuffer(BUCKETS.VERIFICATION_DOCS, name, req.file.buffer, req.file.mimetype, { public: false });

    res.json({
      success: true,
      // Return the object path, NOT a public URL — docs are private.
      url: name,
      path: name,
      filename: name.split('/').pop(),
      originalName: req.file.originalname,
      size: req.file.size
    });
  } catch (error) {
    console.error('Error uploading document:', error);
    res.status(500).json({ message: 'Failed to upload document' });
  }
});

// GET /api/verification-documents/:id/url — returns the authenticated
// download URL (owner or admin). Served via GET /api/files/...
router.get('/verification-documents/:id/url', async (req, res) => {
  try {
    const rows = await query(
      `select * from public.verification_documents where id = $1 limit 1`,
      [req.params.id]
    );
    const doc = rows[0];
    if (!doc) return res.status(404).json({ message: 'Document not found' });
    if (doc.user_id !== req.user.id && !req.user.isAdmin) {
      return res.status(403).json({ message: 'Forbidden' });
    }
    res.json({ url: `/api/files/verification-documents/${doc.file_path}`, expiresIn: 300 });
  } catch (error) {
    console.error('Error resolving document URL:', error);
    res.status(500).json({ message: 'Failed to create document URL' });
  }
});

// ---------------- Admin endpoints (admin only) ----------------

router.get('/admin/verifications/pending', requireAdmin, async (req, res) => {
  try {
    const rows = await query(
      `select v.*, p.username, p.email
       from public.user_verification v
       left join public.profiles p on p.id = v.user_id
       where v.status = 'pending'
       order by v.submitted_at asc`
    );
    res.json(rows);
  } catch (error) {
    console.error('Error fetching pending verifications:', error);
    res.status(500).json({ message: 'Failed to fetch pending verifications' });
  }
});

router.get('/admin/verifications/:verificationId', requireAdmin, async (req, res) => {
  try {
    const vrows = await query(
      `select v.*, p.username, p.email, p.created_at AS user_created_at
       from public.user_verification v
       left join public.profiles p on p.id = v.user_id
       where v.id = $1 limit 1`,
      [req.params.verificationId]
    );
    const verification = vrows[0];
    if (!verification) return res.status(404).json({ message: 'Verification not found' });

    const docs = await query(
      `select * from public.verification_documents where verification_id = $1`,
      [verification.id]
    );

    res.json({ ...verification, documentRecords: docs });
  } catch (error) {
    console.error('Error fetching verification details:', error);
    res.status(500).json({ message: 'Failed to fetch verification details' });
  }
});

router.post('/admin/verifications/:verificationId/approve', requireAdmin, async (req, res) => {
  try {
    const { adminNote } = req.body;
    const rows = await query(
      `select user_id from public.user_verification where id = $1 limit 1`,
      [req.params.verificationId]
    );
    const verification = rows[0];
    if (!verification) return res.status(404).json({ message: 'Verification not found' });

    await transaction(async (client) => {
      await client.query(
        `update public.user_verification
         set status = 'approved', reviewed_at = now(), admin_note = $2
         where id = $1`,
        [req.params.verificationId, adminNote || '']
      );
      await client.query(
        `update public.profiles set verification_status = 'verified', verified_at = now()
         where id = $1`,
        [verification.user_id]
      );
      await client.query(
        `insert into public.verification_logs
           (verification_id, user_id, action, description, performed_by)
         values ($1,$2,'approved',$3,$4)`,
        [req.params.verificationId, verification.user_id,
         adminNote || 'Verification approved', req.user.id]
      );
    });

    res.json({ success: true, message: 'Verification approved successfully' });
  } catch (error) {
    console.error('Error approving verification:', error);
    res.status(500).json({ message: 'Failed to approve verification' });
  }
});

router.post('/admin/verifications/:verificationId/reject', requireAdmin, async (req, res) => {
  try {
    const { rejectionReason } = req.body;
    if (!rejectionReason) return res.status(400).json({ message: 'Rejection reason is required' });

    const rows = await query(
      `select user_id from public.user_verification where id = $1 limit 1`,
      [req.params.verificationId]
    );
    const verification = rows[0];
    if (!verification) return res.status(404).json({ message: 'Verification not found' });

    await transaction(async (client) => {
      await client.query(
        `update public.user_verification
         set status = 'rejected', reviewed_at = now(), rejection_reason = $2
         where id = $1`,
        [req.params.verificationId, rejectionReason]
      );
      await client.query(
        `update public.profiles set verification_status = 'rejected' where id = $1`,
        [verification.user_id]
      );
      await client.query(
        `insert into public.verification_logs
           (verification_id, user_id, action, description, performed_by)
         values ($1,$2,'rejected',$3,$4)`,
        [req.params.verificationId, verification.user_id, rejectionReason, req.user.id]
      );
    });

    res.json({ success: true, message: 'Verification rejected successfully' });
  } catch (error) {
    console.error('Error rejecting verification:', error);
    res.status(500).json({ message: 'Failed to reject verification' });
  }
});

router.get('/admin/verification-stats', requireAdmin, async (req, res) => {
  try {
    const rows = await query(
      `select status, submitted_at from public.user_verification`
    );
    const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    res.json({
      total: rows.length,
      pending: rows.filter((v) => v.status === 'pending').length,
      approved: rows.filter((v) => v.status === 'approved').length,
      rejected: rows.filter((v) => v.status === 'rejected').length,
      this_week: rows.filter((v) => new Date(v.submitted_at).getTime() >= weekAgo).length
    });
  } catch (error) {
    console.error('Error fetching verification stats:', error);
    res.status(500).json({ message: 'Failed to fetch verification stats' });
  }
});

module.exports = router;
