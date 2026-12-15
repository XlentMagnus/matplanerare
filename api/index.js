// Vercel Function: all /api/* requests are rewritten here (see vercel.json)
// and handled by the Express app. Static files in public/ are served by Vercel's CDN.
module.exports = require('../server.js');
