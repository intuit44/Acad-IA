import { strFromU8, strToU8, unzipSync, zipSync } from 'npm:fflate@0.8.3'

import {
  decodeEntityBody,
  ensureRichtextNumberingParts,
  escapeXmlText,
  richtextHtmlToWordXml,
} from '../_shared/richtextWordXml.ts'

export { richtextHtmlToWordXml } from '../_shared/richtextWordXml.ts'

const TEXT_NODE_RE = /<([A-Za-z0-9]+):t\b[^>]*>([\s\S]*?)<\/\1:t>/g

type DecodedTextNode = {
  contentStart: number
  contentEnd: number
  rawText: string
  decodedText: string
  concatStart: number
  concatEnd: number
}

export type RichtextTemplatePatchResult = {
  buffer: Uint8Array
  patchedTags: number
}

function decodeXmlText(value: string): string {
  return value.replace(
    /&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos|nbsp);/gi,
    (entity, body: string) => decodeEntityBody(body) ?? entity,
  )
}

function readDecodedXmlTextChar(
  rawText: string,
  offset: number,
): { text: string; nextOffset: number } {
  if (rawText[offset] === '&') {
    const semi = rawText.indexOf(';', offset + 1)
    if (semi > offset) {
      const entity = rawText.slice(offset + 1, semi)
      const decoded = decodeEntityBody(entity)
      if (decoded != null) return { text: decoded, nextOffset: semi + 1 }
    }
  }

  const codePoint = rawText.codePointAt(offset)
  if (codePoint == null) return { text: '', nextOffset: offset + 1 }
  const text = String.fromCodePoint(codePoint)
  return { text, nextOffset: offset + text.length }
}

function rawOffsetForDecodedOffset(
  rawText: string,
  decodedOffset: number,
): number {
  if (decodedOffset <= 0) return 0

  let rawOffset = 0
  let consumedDecoded = 0
  while (rawOffset < rawText.length && consumedDecoded < decodedOffset) {
    const next = readDecodedXmlTextChar(rawText, rawOffset)
    if (!next.text) break
    rawOffset = next.nextOffset
    consumedDecoded += next.text.length
  }
  return rawOffset
}

function collectDecodedTextNodes(xml: string): DecodedTextNode[] {
  const nodes: DecodedTextNode[] = []
  let concatOffset = 0
  for (const match of xml.matchAll(TEXT_NODE_RE)) {
    const full = match[0]
    const rawText = match[2] ?? ''
    const decodedText = decodeXmlText(rawText)
    const index = match.index ?? 0
    const contentStart = index + full.indexOf('>') + 1
    const contentEnd = contentStart + rawText.length
    nodes.push({
      contentStart,
      contentEnd,
      rawText,
      decodedText,
      concatStart: concatOffset,
      concatEnd: concatOffset + decodedText.length,
    })
    concatOffset += decodedText.length
  }
  return nodes
}

function findDecodedNodeForConcatOffset(
  nodes: DecodedTextNode[],
  offset: number,
) {
  return nodes.find((node, index) => {
    const isLast = index === nodes.length - 1
    return (
      offset >= node.concatStart &&
      (offset < node.concatEnd || (isLast && offset <= node.concatEnd))
    )
  })
}

function xmlPositionForDecodedConcatOffset(
  nodes: DecodedTextNode[],
  offset: number,
): number | null {
  const node = findDecodedNodeForConcatOffset(nodes, offset)
  if (!node) return null

  const decodedOffset = Math.min(
    Math.max(offset - node.concatStart, 0),
    node.decodedText.length,
  )
  return (
    node.contentStart + rawOffsetForDecodedOffset(node.rawText, decodedOffset)
  )
}

function findParagraphRange(
  xml: string,
  xmlPosition: number,
): { start: number; end: number } | null {
  const paragraphStartRe = /<w:p(?:\s|>)/g
  let start = -1
  for (const match of xml.matchAll(paragraphStartRe)) {
    const index = match.index ?? 0
    if (index > xmlPosition) break
    start = index
  }

  const close = '</w:p>'
  const end = xml.indexOf(close, xmlPosition)
  if (start < 0 || end < 0) return null
  return { start, end: end + close.length }
}

function valueForKey(data: Record<string, unknown>, key: string): string {
  const value = data[key]
  if (typeof value === 'string') return value
  return value == null ? '' : String(value)
}

function looksLikeHtml(value: string): boolean {
  return /<\/?[a-z][\s\S]*>/i.test(value)
}

function richtextHtmlValuesForData(
  data: Record<string, unknown>,
  richtextKeys: ReadonlyArray<string>,
): string[] {
  const seen = new Set<string>()
  const values: string[] = []

  for (const key of richtextKeys) {
    const value = valueForKey(data, key).trim()
    if (!value || !looksLikeHtml(value) || seen.has(value)) continue
    seen.add(value)
    values.push(value)
  }

  return values
}

function paragraphDecodedText(xml: string): string {
  return collectDecodedTextNodes(xml)
    .map((node) => node.decodedText)
    .join('')
}

export function patchRenderedRichtextHtmlInXml(
  xml: string,
  data: Record<string, unknown>,
  richtextKeys: ReadonlyArray<string>,
  marcadores: ReadonlyMap<string, string> = new Map(),
): { xml: string; patchedTags: number; usesNumbering: boolean } {
  const values = [
    ...marcadores.keys(),
    ...richtextHtmlValuesForData(data, richtextKeys),
  ]
  if (!values.length) return { xml, patchedTags: 0, usesNumbering: false }

  const nodes = collectDecodedTextNodes(xml)
  if (!nodes.length) return { xml, patchedTags: 0, usesNumbering: false }

  const plainText = nodes.map((node) => node.decodedText).join('')
  const replacements: Array<{ start: number; end: number; xml: string }> = []
  const replacedParagraphs = new Set<string>()
  let usesNumbering = false

  for (const value of values.sort((a, b) => b.length - a.length)) {
    let searchFrom = 0
    while (searchFrom < plainText.length) {
      const startOffset = plainText.indexOf(value, searchFrom)
      if (startOffset < 0) break

      searchFrom = startOffset + Math.max(value.length, 1)
      const xmlPosition = xmlPositionForDecodedConcatOffset(nodes, startOffset)
      if (xmlPosition == null) continue

      const range = findParagraphRange(xml, xmlPosition)
      if (!range) continue

      const replacementId = `${range.start}:${range.end}`
      if (replacedParagraphs.has(replacementId)) continue

      const existingText = paragraphDecodedText(
        xml.slice(range.start, range.end),
      )
      if (existingText.trim() !== value.trim()) continue

      const wordXml = richtextHtmlToWordXml(marcadores.get(value) ?? value)
      usesNumbering ||= wordXml.usesNumbering
      const original = xml.slice(range.start, range.end)
      const props = original.match(/<w:pPr(?:\s[^>]*)?>[\s\S]*?<\/w:pPr>/)?.[0]
      const estilo = props?.match(/<w:pStyle\b[^>]*\/>/)?.[0] ?? ''
      const contenido = props
        ? wordXml.xml.replace(
            /<w:p>(?:<w:pPr>([\s\S]*?)<\/w:pPr>)?/g,
            (_match, nuevas: string | undefined) =>
              '<w:p>' +
              (nuevas ? '<w:pPr>' + estilo + nuevas + '</w:pPr>' : props),
          )
        : wordXml.xml
      replacements.push({ ...range, xml: contenido })
      replacedParagraphs.add(replacementId)
    }
  }

  let patched = xml
  for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
    patched = `${patched.slice(0, replacement.start)}${replacement.xml}${patched.slice(
      replacement.end,
    )}`
  }

  let patchedTags = replacements.length
  for (const [marca, html] of marcadores) {
    if (!patched.includes(marca)) continue
    const texto = paragraphDecodedText(richtextHtmlToWordXml(html).xml)
    const ocurrencias = patched.split(marca)
    patchedTags += ocurrencias.length - 1
    patched = ocurrencias.join(escapeXmlText(texto))
  }
  return { xml: patched, patchedTags, usesNumbering }
}

export function postProcessRenderedDocxRichtext(
  buffer: Uint8Array,
  data: Record<string, unknown>,
  richtextKeys: ReadonlyArray<string>,
  marcadores: ReadonlyMap<string, string> = new Map(),
): RichtextTemplatePatchResult {
  if (!richtextKeys.length) return { buffer, patchedTags: 0 }

  const zip = unzipSync(buffer)
  let patchedTags = 0
  let usesNumbering = false

  for (const [path, entry] of Object.entries(zip)) {
    if (!path.startsWith('word/') || !path.endsWith('.xml')) continue
    const xml = strFromU8(entry)
    const patched = patchRenderedRichtextHtmlInXml(
      xml,
      data,
      richtextKeys,
      marcadores,
    )
    if (patched.patchedTags > 0) {
      zip[path] = strToU8(patched.xml)
      patchedTags += patched.patchedTags
      usesNumbering ||= patched.usesNumbering
    }
  }

  if (patchedTags === 0) return { buffer, patchedTags }
  if (usesNumbering) ensureRichtextNumberingParts(zip)

  return { buffer: zipSync(zip), patchedTags }
}
