/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Gallery route — list generated HTML files in uploads/ for preview.
// Extracted from routes/index.js (Phase-2 #7 split) to keep the aggregator
// lean. Factory returns an express.Router mounted at /api.
// ============================================================
const fs = require('fs');
const path = require('path');
const express = require('express');
const { GENERATED_UPLOADS_DIR } = require('../lib/uploads');

/**
 * @returns {import('express').Router}
 */
function createGalleryRouter() {
  const router = express.Router();

  // ── Gallery route (list generated HTML files in uploads/ for preview) ──
  router.get('/gallery', (req, res) => {
    const uploadsDir = GENERATED_UPLOADS_DIR;
    if (!fs.existsSync(uploadsDir)) return res.json({ files: [] });
    try {
      const files = fs.readdirSync(uploadsDir)
        .filter((f) => f.endsWith('.html') && f.startsWith('doc_'))
        .map((f) => {
          const stat = fs.statSync(path.join(uploadsDir, f));
          return {
            name: f,
            size: stat.size,
            mtime: stat.mtime,
            url: `/uploads/${encodeURIComponent(f)}`,
          };
        })
        .sort((a, b) => b.mtime - a.mtime);
      res.json({ files });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = createGalleryRouter;
