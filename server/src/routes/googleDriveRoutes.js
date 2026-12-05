import { Router } from 'express';

// Google Drive picker for recordings (client/src/lib/googleDrive.js, "📁 מגוגל דרייב" in the recording
// window; Haim, 2026-12-05): the browser connects to Google itself (a token for this tab only, nothing is
// stored here) and downloads the picked file. This only tells it which Google project to use.
// GOOGLE_CLIENT_ID = the same OAuth client as the login (this site's address must be in its "Authorized
// JavaScript origins"); GOOGLE_PICKER_API_KEY = a browser API key of that project, with the Google Picker
// API and Google Drive API enabled. Without the key the button explains what is missing.
const router = Router();

// The defaults are the Google project WhastAppSystem- already uses for its Drive picker (src/utils/googleDrivePicker.ts:
// a browser OAuth client ID and a browser API key — both public by design, they sit in that site's client code),
// same scope (drive.readonly). They work here once this site's address is added to that OAuth client's
// "Authorized JavaScript origins" and to the API key's allowed referrers in Google Cloud.
const DEFAULT_CLIENT_ID = '1078804201809-454g6irigskltnvd6pejt2tu2mc7fbbo.apps.googleusercontent.com';
const DEFAULT_PICKER_KEY = 'AIzaSyC4kQUxD1o6LvE66vMetLRyVvhLfgUrWCA';

router.get('/config', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    clientId: process.env.GOOGLE_DRIVE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || DEFAULT_CLIENT_ID,
    apiKey: process.env.GOOGLE_PICKER_API_KEY || DEFAULT_PICKER_KEY,
  });
});

export default router;
