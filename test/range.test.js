const { test } = require('node:test')
const assert = require('node:assert/strict')
const { respond } = require('../range')

const source = (text) => ({
  size: text.length,
  type: 'audio/wav',
  read: (start, end) => new Blob([text.slice(start, end + 1)]).stream(),
})

const get = async (range, text = '0123456789') => {
  const response = respond(new Request('http://x/', { headers: range ? { range } : {} }), source(text))
  return [response.status, await response.text(), response.headers.get('content-range'), response.headers.get('content-length')]
}

test('byte ranges', async () => {
  assert.deepEqual(await get(), [200, '0123456789', null, '10'])
  assert.deepEqual(await get('bytes=0-'), [206, '0123456789', 'bytes 0-9/10', '10'])
  assert.deepEqual(await get('bytes=3-5'), [206, '345', 'bytes 3-5/10', '3'])
  assert.deepEqual(await get('bytes=9-9'), [206, '9', 'bytes 9-9/10', '1'])
  assert.deepEqual(await get('bytes=8-99'), [206, '89', 'bytes 8-9/10', '2'])
  assert.deepEqual(await get('bytes=-3'), [206, '789', 'bytes 7-9/10', '3'])
  assert.deepEqual(await get('bytes=-99'), [206, '0123456789', 'bytes 0-9/10', '10'])
})

test('ranges outside the file', async () => {
  assert.deepEqual((await get('bytes=10-')).slice(0, 3), [416, '', 'bytes */10'])
  assert.deepEqual((await get('bytes=-0')).slice(0, 3), [416, '', 'bytes */10'])
  assert.deepEqual((await get('bytes=0-', '')).slice(0, 3), [416, '', 'bytes */0'])
})

test('unusable ranges are ignored', async () => {
  for (const range of ['bytes=-', 'bytes=5-3', 'bytes=a-b', 'items=0-1', 'bytes=0-1,4-5']) {
    assert.equal((await get(range))[0], 200, range)
  }
  assert.deepEqual(await get(undefined, ''), [200, '', null, '0'])
})
