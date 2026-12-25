const COLUMNS = ['id', 'name', 'created', 'files']

// Quotes are only needed around text that would otherwise look like several cells.
const cell = (value) => (/[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value)

const row = (values) => values.map(cell).join(',') + '\r\n'

// Without this mark at the start, Excel doesn't read the file as UTF-8 and garbles IPA.
const UTF8_MARK = '\ufeff'

export async function exportItems (items) {
  const rows = items.map(({ id, name, created, files }) => row([id, name, created, files.join('; ')]))
  return UTF8_MARK + row(COLUMNS) + rows.join('')
}
