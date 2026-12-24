// Compression locale des photos volumineuses. Conserver l'original en cas
// d'échec, de format animé, ou si la réécriture n'allège pas réellement le fichier.
export async function prepareWhatsAppPhoto(file: File): Promise<Blob> {
  if (file.size < 300 * 1024 || typeof createImageBitmap !== 'function') return file;
  let image: ImageBitmap | undefined;
  let canvas: HTMLCanvasElement | undefined;
  try {
    if (file.type === 'image/webp' || file.type === 'image/png') {
      const header = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
      // Le drapeau Animation du bloc VP8X est le deuxième bit de cet octet.
      if (file.type === 'image/webp' && new DataView(header.buffer).getUint32(12) === 0x56503858 && (header[20] & 2)) return file;
      if (file.type === 'image/png') {
        // acTL avant IDAT indique une animation APNG.
        const chunks = new DataView(header.buffer);
        let offset = 8;
        while (offset + 8 <= header.length && chunks.getUint32(offset + 4) !== 0x49444154) {
          if (chunks.getUint32(offset + 4) === 0x6163544c) return file;
          offset += chunks.getUint32(offset) + 12;
        }
        if (offset + 8 > header.length) return file;
      }
    }
    image = await createImageBitmap(file);
    const scale = Math.min(1, 1920 / Math.max(image.width, image.height));
    canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d');
    if (!context) return file;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const type = file.type === 'image/jpeg' ? file.type : 'image/webp';
    const result = await new Promise<Blob | null>(resolve => canvas!.toBlob(resolve, type, 0.86));
    return result?.type === type && result.size > 0 && result.size < file.size * 0.95 ? result : file;
  } catch {
    return file;
  } finally {
    image?.close();
    if (canvas) canvas.width = canvas.height = 0;
  }
}
