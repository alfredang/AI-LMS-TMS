import dns from 'dns';
import http from 'http';
import https from 'https';
import net from 'net';

/**
 * Downloads an image from a link a person typed. Only public web addresses are
 * read (checked again on every redirect and on the address really connected to),
 * only photo formats are kept, and time and size are limited.
 */
export const IMAGE_FETCH_LIMITS = { bytes: 10 * 1024 * 1024, milliseconds: 15000, redirects: 5 };
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

/** Its message is written for the person who typed the link. */
export class ImageLinkError extends Error {}

const blocked = new net.BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as [string, number][]) blocked.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]] as [string, number][]) blocked.addSubnet(address, bits, 'ipv6');
const globalV6 = new net.BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

/** True for an address on the public internet. */
export function isPublicAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) return globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
  return false;
}

/** The link when it may be opened at all; throws an ImageLinkError otherwise. */
export function checkedImageUrl(value: string, base?: string): URL {
  let url: URL;
  try { url = new URL(value, base); } catch { throw new ImageLinkError('A valid image URL is required.'); }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password || !host
    || (net.isIP(host) !== 0 && !isPublicAddress(host))) {
    throw new ImageLinkError('Only a public web address can be used for the image.');
  }
  return url;
}

/** DNS lookup for the connection itself, so the address checked is the address used. */
export const publicLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, found) => {
    if (err) return callback(err, '', 0);
    const list = found as dns.LookupAddress[];
    if (!list.length || list.some((a) => !isPublicAddress(a.address))) {
      return callback(new ImageLinkError('Only a public web address can be used for the image.') as NodeJS.ErrnoException, '', 0);
    }
    if (options.all) return (callback as any)(null, list);
    return callback(null, list[0].address, list[0].family);
  });
};

interface Answer { redirect?: string; mimeType?: string; buffer?: Buffer }

function requestOnce(url: URL, signal: AbortSignal): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const req = client.get(url, { lookup: publicLookup, signal, agent: false, headers: { accept: 'image/*', 'user-agent': 'Mozilla/5.0 (image import)' } }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.destroy();
        return resolve({ redirect: res.headers.location });
      }
      if (status !== 200) {
        res.destroy();
        return reject(new ImageLinkError(`The image link answered ${status}.`));
      }
      const mimeType = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!PHOTO_TYPES.includes(mimeType)) {
        res.destroy();
        return reject(new ImageLinkError('The provided URL does not point to a JPG, PNG, GIF or WebP image.'));
      }
      const parts: Buffer[] = [];
      let size = 0;
      res.on('data', (part: Buffer) => {
        size += part.length;
        if (size > IMAGE_FETCH_LIMITS.bytes) {
          reject(new ImageLinkError('The image is larger than 10 MB.'));
          return res.destroy();
        }
        parts.push(part);
      });
      res.on('end', () => resolve({ mimeType, buffer: Buffer.concat(parts) }));
      res.on('error', reject);
    });
    req.on('error', reject);
  });
}

export async function fetchPublicImage(link: string): Promise<{ buffer: Buffer; mimeType: string; url: URL }> {
  const signal = AbortSignal.timeout(IMAGE_FETCH_LIMITS.milliseconds);
  let url = checkedImageUrl(link);
  for (let i = 0; i <= IMAGE_FETCH_LIMITS.redirects; i++) {
    let answer: Answer;
    try {
      answer = await requestOnce(url, signal);
    } catch (e) {
      if (e instanceof ImageLinkError) throw e;
      console.warn('[image import] download failed:', (e as Error)?.message);
      throw new ImageLinkError('The image could not be downloaded from that link.');
    }
    if (!answer.redirect) return { buffer: answer.buffer!, mimeType: answer.mimeType!, url };
    url = checkedImageUrl(answer.redirect, url.href);
  }
  throw new ImageLinkError('The image link redirects too many times.');
}
