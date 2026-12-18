const signature = 'PATCHIMG';
const headerSize = signature.length + 4;

export function packProject(project, images) {
  const assets = images.map(({ size, type }) => ({ size, type }));
  const manifest = new TextEncoder().encode(JSON.stringify({ ...project, assets }));
  const header = new Uint8Array(headerSize);
  header.set(new TextEncoder().encode(signature));
  new DataView(header.buffer).setUint32(signature.length, manifest.length);
  return new Blob([header, manifest, ...images], { type: 'application/octet-stream' });
}

export async function unpackProject(file) {
  const header = await file.slice(0, headerSize).arrayBuffer();
  const signatureBytes = new Uint8Array(header).subarray(0, signature.length);
  if (new TextDecoder().decode(signatureBytes) !== signature) {
    return { project: JSON.parse(await file.text()), images: null };
  }

  const manifestSize = new DataView(header).getUint32(signature.length);
  let offset = headerSize + manifestSize;
  if (!manifestSize || offset > file.size) throw new Error('工程文件清单不完整。');
  const { assets, ...project } = JSON.parse(await file.slice(headerSize, offset).text());
  // Detach the assets from the original file so overwriting it can safely be followed by another save.
  const payload = await new Response(file.slice(offset).stream()).blob();
  const payloadStart = offset;
  const images = assets.map(({ size, type }) => {
    if (!Number.isSafeInteger(size) || size <= 0 || offset + size > file.size || typeof type !== 'string') {
      throw new Error('工程中的图片数据不完整。');
    }
    const image = payload.slice(offset - payloadStart, offset - payloadStart + size, type);
    offset += size;
    return image;
  });
  if (offset !== file.size) throw new Error('工程中的图片数据大小不匹配。');
  return { project, images };
}
