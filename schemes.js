// The app's own kinds of address. Electron allows only one call to register
// them, before the app is ready, so they're all here.
//
// app://: the app's page (app-protocol.js)
// extension://: the files of one extension (sandbox.js)
const { protocol } = require('electron')

protocol.registerSchemesAsPrivileged(['app', 'extension'].map((scheme) => (
  { scheme, privileges: { standard: true, secure: true, supportFetchAPI: true } }
)))
