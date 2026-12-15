// `npm run smoke:main` — after `electron-vite build`: evaluates the built main bundle in Electron and quits before
// anything starts (no window, no database, no background work). An import cycle in the wrong order (a module reading
// another's export before that module has run) throws here instead of on the owner's computer at start-up.
const { app } = require('electron');
const { join } = require('path');

app.requestSingleInstanceLock = () => false; // the bundle's own "another copy is running" path: it quits at once
const quit = app.quit.bind(app);
app.quit = () => {
  process.stdout.write('smoke:main ok, the main bundle evaluated\n');
  quit();
};
try {
  require(join(__dirname, '..', 'out', 'main', 'index.js'));
} catch (e) {
  process.stderr.write(`smoke:main FAILED\n${e && e.stack ? e.stack : String(e)}\n`);
  app.exit(1);
}
