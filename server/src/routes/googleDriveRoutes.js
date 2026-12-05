import { Router } from 'express';

// Google Drive picker for recordings (client/src/lib/googleDrive.js, "📁 מגוגל דרייב" in the recording
// window; Haim, 2026-12-05): the browser connects to Google itself (a token for this tab only, nothing is
// stored here) and downloads the picked file. This only tells it which Google project to use.
// GOOGLE_CLIENT_ID = the same OAuth client as the login (this site's address must be in its "Authorized
// JavaScript origins"); GOOGLE_PICKER_API_KEY = a browser API key of that project, with the Google Picker
// API and Google Drive API enabled. Without the key the button explains what is missing.
const router = Router();

router.get('/config', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    clientId: process.env.GOOGLE_CLIENT_ID || '',
    apiKey: process.env.GOOGLE_PICKER_API_KEY || '',
  });
});

export default router;
