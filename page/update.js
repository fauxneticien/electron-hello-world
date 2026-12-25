const update = document.getElementById('update')
const showUpdate = () => { update.hidden = false }
window.updater.onDownloaded(showUpdate)
// It may have downloaded before this page was loaded.
window.updater.ready().then(({ value }) => { if (value) showUpdate() })
update.onclick = () => attempt(() => unwrap(window.updater.install()))
