/**
 * Canvas that accepts every drawing call and draws nothing. The faces of the signs do
 * not matter to the geometry tests, but their position does.
 */
const context = new Proxy({}, {
  get: (_target, name) => (name === 'createImageData'
    ? (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) })
    : () => undefined),
  set: () => true,
});

Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => context }) } });
