import { readFile } from 'node:fs/promises';
import { manifestFor, publishRepository } from './publish.mjs';

const repo = 'altale0218/fitcalendar-releases';
const branch = 'main';
const pages = new URL('https://fitcalendar-updates.pages.dev/');
const gitee = new URL('https://gitee.com/altalatic/fitcalendar-releases/');
const githubCatalog = new URL('https://raw.githubusercontent.com/' + repo + '/' + branch + '/update/');
// Pages streams multipart APKs. Apply the same total size limit as the Android updater.
const apkMaxBytes = 200 * 1024 * 1024;

async function download(url, allowRedirect = false) {
  const response = await fetch(url, {
    redirect: allowRedirect ? 'follow' : 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(120000)
  });
  if (!response.ok) throw Error(url.host + ' HTTP ' + response.status);
  return response;
}

async function main() {
  const request = JSON.parse(await readFile('update/mirror-request.json', 'utf8'));
  const { channel, versionCode, sha256 } = request;
  if (!['stable', 'beta'].includes(channel) || !Number.isSafeInteger(versionCode) ||
      versionCode < 1 || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw Error('Invalid mirror request');
  }

  const fromGitee = request.source === 'gitee';
  const origin = fromGitee ? new URL('raw/master/update/',gitee) : pages;
  const catalog = await (await download(new URL(channel + '.json', origin),fromGitee)).json();
  const filename = 'fitcalendar-' + channel + '-' + versionCode + '-' + sha256.slice(0, 16) + '.apk';
  const tag = 'fitcalendar-' + channel + '-' + versionCode;
  const source = fromGitee ? new URL('releases/download/' + tag + '/' + filename, gitee) : new URL(filename,pages);
  if (catalog.schema !== 1 || catalog.packageName !== 'com.fitcalendar.app' ||
      catalog.channel !== channel || catalog.versionCode !== versionCode || catalog.sha256 !== sha256 ||
      catalog.url !== source.href || !Number.isSafeInteger(catalog.bytes) ||
      catalog.bytes < 1 || catalog.bytes > apkMaxBytes) {
    throw Error('Mirror catalog does not match the authorized mirror request');
  }

  const response = await download(source,fromGitee);
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > catalog.bytes) throw Error('Mirror APK is larger than the authorized catalog');
    chunks.push(chunk);
  }
  const apk = Buffer.concat(chunks, length);
  const payload = manifestFor(channel, catalog.version, versionCode, apk, catalog.notes);
  if (payload.bytes !== catalog.bytes || payload.sha256 !== sha256) {
    throw Error('Mirror APK differs from the authorized catalog');
  }
  await publishRepository('github', { repo, branch }, githubCatalog, payload, apk, filename);
  console.log('GitHub release asset and catalog verified');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
