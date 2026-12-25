const button = document.getElementById('update')
window.updater.onDownloaded(() => button.hidden = false)
button.onclick = () => window.updater.install()
