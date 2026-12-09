import { createRequire } from 'node:module'

import { describe, expect, test } from 'bun:test'

import { convertirHtmlWord, firmaContenidoWord } from './formato'

const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
  JSDOM: new () => {
    window: { DOMParser: typeof DOMParser; close: () => void }
  }
}

function conDom<T>(html: string, procesar: (html: string) => T) {
  const dom = new JSDOM()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser')
  try {
    Object.defineProperty(globalThis, 'DOMParser', {
      configurable: true,
      value: dom.window.DOMParser,
    })
    return procesar(html)
  } finally {
    if (original) Object.defineProperty(globalThis, 'DOMParser', original)
    else Reflect.deleteProperty(globalThis, 'DOMParser')
    dom.window.close()
  }
}

const convertir = (html: string) => conDom(html, convertirHtmlWord)

describe('conversión de Word al editor de Acad-IA', () => {
  test('conserva formato compatible y descarta el envoltorio de Word', () => {
    expect(
      convertir(
        '<div class="WordSection1"><p style="text-align:center">' +
          '<span style="font-weight:700;font-style:italic">Sección</span></p></div>',
      ),
    ).toEqual({
      html: '<p style="text-align: center;"><em><strong>Sección</strong></em></p>',
      pierdeFormato: false,
    })
  })

  test('reconstruye listas numeradas desde los párrafos de Word', () => {
    expect(
      convertir(
        '<p style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">1. </span>Primero</p>' +
          '<p style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">2. </span>Segundo</p>',
      ),
    ).toEqual({
      html: '<ol><li>Primero</li><li>Segundo</li></ol>',
      pierdeFormato: false,
    })
  })

  test('advierte sobre las imágenes y sanitiza los enlaces', () => {
    const result = convertir(
      '<p><img src="image.png"><a href="javascript:alert(1)">Texto</a></p>',
    )
    expect(result.pierdeFormato).toBe(true)
    expect(result.html).toContain('Texto')
    expect(result.html).not.toContain('javascript:')
    expect(result.html).not.toContain('<img')
  })
})

test('traduce los estilos de título, énfasis y texto fuerte de Word', () => {
  expect(
    convertir(
      '<p class="MsoHeading2">Perfil</p><p><span class="MsoEmphasis">Texto</span> <span class="MsoStrong">fuerte</span></p>',
    ),
  ).toEqual({
    html: '<h2>Perfil</h2><p><em>Texto</em> <strong>fuerte</strong></p>',
    pierdeFormato: false,
  })
})

test('la decoración de Word no cuenta como edición, pero la cursiva sí', () => {
  const firma = (html: string) => conDom(html, firmaContenidoWord)
  expect(firma('<p>Texto</p>')).toBe(
    firma(
      '<html><head><meta name="Generator" content="Word"></head><body><div class="WordSection1"><p style="color:#225588"><span>Texto</span></p></div></body></html>',
    ),
  )
  expect(firma('<p>Texto</p>')).not.toBe(firma('<p><i>Texto</i></p>'))
  expect(firma('<p><i>Texto</i></p>')).toBe(firma('<p><em>Texto</em></p>'))
  expect(firma('<p>&nbsp;</p>')).toBe(firma('<p><br></p>'))
})
