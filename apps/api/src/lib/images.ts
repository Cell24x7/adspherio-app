/**
 * SEC-07: uploaded images are decoded and written out again before anyone else sees them. That
 * drops EXIF and other metadata (GPS, camera, editing history) and anything hidden after the image
 * data, and a file that is not really an image fails here instead of in a viewer.
 */
import sharp from 'sharp';

/**
 * The image, decoded and encoded again in the same format, with no metadata. `orient` turns a
 * phone photo the right way up first (the EXIF orientation is dropped with the rest).
 */
export async function reencodeImage(
  buffer: Buffer,
  mime: string,
  { orient = false }: { orient?: boolean } = {},
): Promise<Buffer> {
  // Animated GIF and WebP keep every frame; limitInputPixels stops decompression bombs.
  let image = sharp(buffer, { animated: true, limitInputPixels: 50_000_000 });
  if (orient) image = image.rotate();
  switch (mime) {
    case 'image/jpeg':
      return image.jpeg({ quality: 90, mozjpeg: true }).toBuffer();
    case 'image/png':
      return image.png({ compressionLevel: 9 }).toBuffer();
    case 'image/gif':
      return image.gif().toBuffer();
    case 'image/webp':
      return image.webp({ quality: 90 }).toBuffer();
    default:
      throw new Error(`Cannot re-encode ${mime}`);
  }
}
