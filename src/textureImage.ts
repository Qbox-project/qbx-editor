import { bestMip, textureLevelSize, textureMip, type TextureData } from './assetFormats';
import type { AssetTexture } from './assetTypes';
import { encodePng, MAX_IMAGE_SIDE, type Image } from './pngCodec';
import { resize, textureKind } from './textureEncode';
import type { TexturePixels, PreviewTexture } from './textureTypes';

type TextureInfo = Pick<AssetTexture, 'name' | 'width' | 'height' | 'encoding'>;

/** Export and large-image preview share the same bounds and full-resolution decoder. */
async function largestLevel(texture: TextureInfo, bytes: Buffer): Promise<Image> {
    const { width, height, name, encoding } = texture;
    if (!encoding) { throw new Error(`${name} uses an encoding that cannot be exported.`); }
    if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE) { throw new Error(`${name} is larger than ${MAX_IMAGE_SIDE} pixels and cannot be exported.`); }
    const size = textureLevelSize(width, height, encoding);
    if (bytes.length < size) { throw new Error(`${name} is not stored completely in this file.`); }
    const { decodeAssetTexture } = await import('./assetTextureDecode.mjs');
    return { width, height, rgba: decodeAssetTexture(bytes.subarray(0, size), width, height, encoding, MAX_IMAGE_SIDE * MAX_IMAGE_SIDE) };
}

export async function texturePng(texture: TextureInfo, bytes: Buffer): Promise<Buffer> {
    return encodePng(await largestLevel(texture, bytes));
}

/** Only metadata crosses the webview boundary until the user selects an embedded texture. */
export function embeddedTextureInfo(texture: TextureData): PreviewTexture {
    const { id, name, width, height, format, encoding, mipCount, previewMip, notes } = texture;
    const scaled = !!encoding && previewMip === undefined && width <= MAX_IMAGE_SIDE && height <= MAX_IMAGE_SIDE;
    return { id, name, width, height, format, encoding, mipCount, previewMip: scaled ? 0 : previewMip, scaled,
        notes: scaled ? ['No small mip is stored. The preview is reduced to one megapixel or less. PNG export keeps the original size.'] : notes };
}

export async function embeddedPixels(bytes: Buffer, textures: readonly TextureData[], textureId: number, mip: number): Promise<TexturePixels> {
    const texture = textures[textureId];
    if (texture?.encoding && mip === 0 && embeddedTextureInfo(texture).scaled) {
        const image = await largestLevel(texture, bytes.subarray(texture.offset, texture.offset + texture.length));
        const shift = bestMip(image.width, image.height, 16)!;
        const scaled = resize(image, Math.max(1, image.width >> shift), Math.max(1, image.height >> shift), textureKind(texture.name, texture.encoding));
        return { textureId, mip, width: scaled.width, height: scaled.height, encoding: 'RGBA8', data: scaled.rgba };
    }
    const { data, ...level } = textureMip({ bytes, textures }, textureId, mip);
    return { textureId, mip, ...level, data: new Uint8Array(data) };
}
