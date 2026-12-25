// Answers calls from the page with plain data: { value } or { error }.
// A thrown error would reach the page with a prefix from Electron added
// to its message, and without its code.
const { ipcMain } = require('electron')

exports.answer = (channel, fn) => {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return { value: await fn(...args) }
    } catch (err) {
      console.error(`${channel} failed:`, err)
      return { error: { message: err.message, code: err.code } }
    }
  })
}
