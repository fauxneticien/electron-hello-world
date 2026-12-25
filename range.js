// Answers a request with all or part of a source (see openLocal in media.js).
// Players ask for parts in order to seek; Electron doesn't do this for us.

// 'bytes=5-9', 'bytes=5-' or 'bytes=-3' (the last 3) -> { start, end }, both included.
// null: no usable range, send everything. undefined: outside the file.
function parseRange (header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '')
  if (!match || (!match[1] && !match[2])) return null

  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  if (match[1] && match[2] && Number(match[2]) < start) return null
  return start < size && start <= end ? { start, end } : undefined
}

exports.respond = (request, source) => {
  const { size, type } = source
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes' }

  const range = parseRange(request.headers.get('range'), size)
  if (range === undefined) {
    return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } })
  }

  const { start, end } = range ?? { start: 0, end: size - 1 }
  headers['Content-Length'] = String(end - start + 1)
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`

  return new Response(size ? source.read(start, end) : null, { status: range ? 206 : 200, headers })
}
