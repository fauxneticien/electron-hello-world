// Shows what the page's origin allows.

const checks = {
  'Versions': () => `Electron ${versions.electron}, Chromium ${versions.chrome}`,
  'Origin': () => `${location.origin} (${location.href})`,
  'Secure context': () => isSecureContext,
  'Cross-origin isolated': () => crossOriginIsolated,
  'Shared memory (WASM threads)': () => {
    new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true })
    return typeof SharedArrayBuffer === 'function'
  },
  'Fetch a neighbouring file': async () => (await fetch('worker.js')).ok,
  'Import a module': async () => (await import('./module.js')).default,
  'Module worker': () => new Promise((resolve, reject) => {
    const worker = new Worker('worker.js', { type: 'module' })
    worker.onmessage = (event) => resolve(event.data)
    worker.onerror = (event) => reject(new Error(event.message || 'worker did not start'))
  }),
  'Read a file outside the page': async () => {
    for (const url of ['file:///etc/hosts', '/%2e%2e%2fpackage.json']) {
      const response = await fetch(url).catch(() => null)
      if (response?.ok) return `Yes, ${url}`
    }
    return 'No'
  },
  'localStorage, times opened': () => {
    const n = Number(localStorage.getItem('opened') ?? 0) + 1
    localStorage.setItem('opened', n)
    return n
  },
  'OPFS, times opened': async () => {
    const root = await navigator.storage.getDirectory()
    const handle = await root.getFileHandle('opened.txt', { create: true })
    const n = Number(await (await handle.getFile()).text()) + 1
    const out = await handle.createWritable()
    await out.write(String(n))
    await out.close()
    return n
  },
}

const table = document.getElementById('checks')

;(async () => {
  for (const [name, check] of Object.entries(checks)) {
    const row = table.insertRow()
    row.insertCell().textContent = name
    const cell = row.insertCell()
    try {
      cell.textContent = String(await check())
    } catch (err) {
      cell.textContent = `Failed: ${err.message}`
    }
  }
  table.dataset.done = 'true'
})()
