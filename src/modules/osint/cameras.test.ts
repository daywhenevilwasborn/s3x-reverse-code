import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { NO_PAGE } from '@shared/events';
import { osintContract } from './contract';
import { cameraPicture, pictureAllowed } from './feeds/roads';
import { fromLithuanianGrid, parseAustin, parseCalgary, parseColumbia, parseLithuania, parseOregon, parseSeattle, parseToronto, parseTyrol, parseWashington } from './feeds/roads-more';
import { point } from './feeds/common';
import { judge, judgeVideo, Links } from './links';
import { pageOf, videoOf } from './sites';
import { LISTS } from './world/lists';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});
const boot = (answer: (url: string) => Response | null | Promise<Response>) => {
  app = createTestApp({ now: '2026-12-31T12:00:00.000Z' });
  app.http.handler = (async (url: string) => (await answer(url)) ?? new Response('', { status: 404 })) as never;
  return app;
};
const html = (title: string) => new Response(`<html><title>${title}</title>`, { headers: { 'content-type': 'text/html' } });
/** a webcam at an address of bare numbers: no name has to be looked up for it */
const cam = (host: number, page: string, lon = 10) => point({ id: `node/${host}${page}`, lon, lat: 50, title: page, kind: 'webpage', url: `https://203.0.113.${host}/${page}` })!;

describe('osint: a webcam’s link', () => {
  it('is gone only when its own page is gone, not when a door is closed or the internet is off', () => {
    const asked = 'https://town.example/cam/harbour';
    const page = (url: string, title = 'Harbour') => judge(asked, { url, title }, true);
    expect(page(asked)).toBe('ok');
    expect(page('https://www.town.example/webcams/harbour')).toBe('ok');
    expect(page('https://town.example/')).toBe('gone');
    expect(page('https://town.example/index.php')).toBe('gone');
    expect(page(asked, 'Error 404 | Town')).toBe('gone');
    expect(page(asked, 'Strony nie znaleziono')).toBe('gone');
    expect(judge('https://town.example', { url: 'https://town.example/', title: '' }, true)).toBe('ok');
    const fault = (error: string, online = true) => judge(asked, { error }, online);
    expect(['HTTP 404', 'HTTP 410', 'getaddrinfo ENOTFOUND town.example'].map((e) => fault(e))).toEqual(['gone', 'gone', 'gone']);
    expect(['HTTP 403', 'HTTP 503', 'fetch failed CERT_HAS_EXPIRED', 'The operation was aborted due to timeout'].map((e) => fault(e))).toEqual(['unsure', 'unsure', 'unsure', 'unsure']);
    expect(fault('getaddrinfo ENOTFOUND town.example', false)).toBe('unsure');
  });

  it('a broadcast that ended is gone, one that begins later or may not stand on other sites is not', () => {
    const player = (status: string, reason?: string) => `{\\"previewPlayabilityStatus\\":{\\"status\\":\\"${status}\\"${reason ? `,\\"reason\\":\\"${reason}\\"` : ''}}}`;
    expect(judgeVideo(player('OK'))).toBe('ok');
    expect(judgeVideo('{"playabilityStatus":{"status":"ERROR","reason":"This video is unavailable"}}')).toBe('gone');
    expect(judgeVideo(player('UNPLAYABLE', 'This live stream recording is not available.'))).toBe('gone');
    expect(judgeVideo(player('UNPLAYABLE', 'Playback on other websites has been disabled'))).toBe('unsure');
    expect(judgeVideo(player('LIVE_STREAM_OFFLINE', 'This live event will begin in 2 hours.'))).toBe('unsure');
    expect(judgeVideo(player('ERROR', 'Video player configuration error'))).toBe('unsure');
    expect(judgeVideo('<html>')).toBe('unsure');
  });

  it('is looked at quietly while it is on the screen, one question at a time to a site, and leaves the map when it is dead', async () => {
    let [now, most] = [0, 0];
    const asked: string[] = [];
    const links = new Links(
      boot(async (url) => {
        asked.push(url);
        most = Math.max(most, (now += 1));
        await new Promise((r) => setTimeout(r, 2));
        now -= 1;
        return url.endsWith('dead') ? new Response('', { status: 404 }) : html('Harbour');
      }).ctx,
    );
    const marks = [cam(5, 'a', 14), cam(5, 'dead', 12), cam(5, 'b', 11), cam(5, 'c', 10)];
    const first = await links.sift(marks, [10, 50]);
    expect(first.points).toHaveLength(4);
    expect(first.waiting).toBe(true);
    await expect.poll(async () => (await links.sift(marks, [10, 50])).waiting).toBe(false);
    expect((await links.sift(marks, [10, 50])).points.map((p) => p.title)).toEqual(['a', 'b', 'c']);
    expect(most).toBe(1);
    // the nearest to the middle of the screen first, and nothing twice
    expect(asked.map((u) => u.split('/').at(-1))).toEqual(['c', 'b', 'dead', 'a']);
    app!.clock.advanceMinutes(15 * 24 * 60);
    expect((await links.sift(marks, [10, 50])).points).toHaveLength(4);
  });
});

describe('osint: the page of a camera’s owner', () => {
  it('a video opens in its own player, anything else as it is', () => {
    const id = 'abcdefghi-1';
    for (const url of [`https://www.youtube.com/watch?v=${id}&t=3`, `https://youtu.be/${id}?si=x`, `https://www.youtube.com/live/${id}`, `https://m.youtube.com/embed/${id}`]) expect(videoOf(url)).toBe(id);
    expect(videoOf('https://www.youtube.com/@town/live')).toBe('');
    expect(videoOf('https://town.example/watch?v=abcdefghi-1')).toBe('');
    expect(pageOf(`https://youtu.be/${id}`)).toMatchObject({ url: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&mute=1` });
    expect(pageOf('https://town.example/cam')).toEqual({ url: 'https://town.example/cam' });
  });

  it('only a page our own lists name is opened, and none where there is no window for it', async () => {
    const image = 'https://atmsqf.iowadot.gov/snapshots/Public/1.jpg';
    const { ctx, client } = boot((url) => (url.includes('arcgis.com') ? new Response(JSON.stringify({ features: [{ attributes: { FID: 1, Desc_: 'bridge', ImageURL: image, latitude: 41, longitude: -93 } }] })) : null));
    const osint = client(osintContract);
    expect(await osint.siteOpen({ url: image })).toBeNull();
    const opened: string[] = [];
    ctx.platform.cameraSite = { open: (url) => (opened.push(url), { ...NO_PAGE, open: true, url }), bounds: () => undefined, nav: () => NO_PAGE };
    expect(await osint.siteOpen({ url: image })).toMatchObject({ open: true });
    expect(await osint.siteOpen({ url: 'https://town.example/cam' })).toBeNull();
    expect(opened).toEqual([image]);
    // the card was closed before its page was found
    const late = osint.siteOpen({ url: image });
    await osint.siteNav({ action: 'close' });
    expect(await late).toBeNull();
    expect(opened).toEqual([image]);
  });
});

describe('osint: more agencies', () => {
  it('every list becomes cameras with a picture that may be opened, without those switched off', () => {
    const lists = [
      parseWashington({ features: [{ attributes: { OBJECTID: 7, CameraTitle: 'I-5', ImageURL: 'https://images.wsdot.wa.gov/orflow/005vc13180.jpg' }, geometry: { x: -122, y: 47 } }, { attributes: { OBJECTID: 8, ImageURL: 'https://www.tripcheck.com/RoadCams/cams/x.jpg' }, geometry: { x: -122, y: 46 } }] }),
      parseOregon({ features: [{ attributes: { cameraId: 277, filename: 'I-5 at Hugo_pid1.JPG', latitude: 46, longitude: -123, title: 'US101' } }] }),
      parseColumbia([{ id: 99, name: 'Hill', caption: 'looking west', is_on: true, should_appear: true, region_name: 'Northern', location: { coordinates: [-122, 53] } }, { id: 98, name: 'off', is_on: false, should_appear: true, location: { coordinates: [-122, 53] } }]),
      parseSeattle({ Features: [{ PointCoordinate: [47, -122], Cameras: [{ Id: 'CMR-1', Description: 'Way', ImageUrl: 'Way_NS.jpg', Type: 'sdot' }, { Id: 'W-1', ImageUrl: 'x.jpg', Type: 'wsdot' }] }] }),
      parseAustin([{ camera_id: '229', location_name: ' BLVD  /  LN', camera_status: 'TURNED_ON', screenshot_address: 'https://cctv.austinmobility.io/image/229.jpg', location: { coordinates: [-97, 30] } }, { camera_id: '1', camera_status: 'REMOVED', location: { coordinates: [-97, 30] } }]),
      parseCalgary([{ camera_url: { url: 'https://trafficcam.calgary.ca/loc0.jpg' }, camera_location: 'Trail', point: { coordinates: [-114, 50] } }]),
      parseToronto({ features: [{ properties: { REC_ID: 8012, IMAGEURL: 'https://opendata.toronto.ca/transportation/tmc/rescucameraimages/CameraImages/loc8012.jpg', MAINROAD: 'A ST', CROSSROAD: 'B ST' }, geometry: { coordinates: [[-79, 43]] } }] }),
      parseLithuania([{ id: 72, name: 'A1 10,04', roadName: 'A1', image: 'https://eismoinfo.lt/eismoinfo-backend/image-provider/camera/last?id=72', x: 576_154, y: 6_056_867 }, { id: 73, name: 'nowhere' }]),
    ];
    expect(lists.map((l) => l.map((p) => p.id).join())).toEqual(['wa-7', 'or-277', 'bc-99', 'sea-CMR-1', 'atx-229', 'yyc-loc0.jpg', 'tor-8012', 'lt-72']);
    for (const [p] of lists) expect(pictureAllowed(p!.image), p!.image).toBe(true);
    expect(lists[4]![0]!.title).toBe('BLVD / LN');
  });

  it('South Tyrol gives only what is free for any use and has a picture of its own', () => {
    const row = (Id: string, more: object) => ({ Id, Webcamurl: 'https://valley.example/now.jpg', Webcamname: { en: 'Valley' }, LicenseInfo: { License: 'CC0', ClosedData: false }, GpsInfo: [{ Latitude: 46.7, Longitude: 12.2 }], ...more });
    expect(parseTyrol({ Items: [row('A', {}), row('B', { LicenseInfo: { License: '', ClosedData: false } }), row('C', { Webcamurl: 'https://valley.example/player' }), row('D', { GpsInfo: null })] }).map((p) => p.id)).toEqual(['bz-A']);
  });

  it('the cameras of an agency that is silent today stay, and are asked for again soon', async () => {
    const row = (id: number) => ({ attributes: { FID: id, Desc_: 'bridge', ImageURL: `https://atmsqf.iowadot.gov/snapshots/Public/${id}.jpg`, latitude: 41, longitude: -93 } });
    const town = { camera_url: { url: 'https://trafficcam.calgary.ca/loc0.jpg' }, camera_location: 'Trail', point: { coordinates: [-114, 50] } };
    let calgary = true;
    let asked = 0;
    const { client, clock } = boot((url) => {
      if (url.includes('arcgis.com')) return new Response(JSON.stringify({ features: [row((asked += 1))] }));
      return url.includes('data.calgary.ca') && calgary ? new Response(JSON.stringify([town])) : null;
    });
    const osint = client(osintContract);
    const ids = async () => (await osint.layer({ id: 'roadcams' })).points.map((p) => p.id);
    expect(await ids()).toEqual(['ia-1', 'yyc-loc0.jpg']);
    calgary = false;
    clock.advanceMinutes(20);
    await ids();
    await expect.poll(ids).toEqual(['ia-2', 'yyc-loc0.jpg']);
    expect(asked).toBe(2);
  });

  it('one is led to the nearest camera that answers, not to the nearest mark', async () => {
    const cam = (n: number, lon: number) => ({ camera_url: { url: `https://trafficcam.calgary.ca/loc${n}.jpg` }, camera_location: `Trail ${n}`, point: { coordinates: [lon, 50] } });
    const asked: string[] = [];
    const { client } = boot((url) => {
      if (url.includes('data.calgary.ca')) return new Response(JSON.stringify([cam(1, 10.1), cam(2, 10.2), cam(3, 10.3)]));
      if (url.includes('trafficcam')) asked.push(url);
      return url.endsWith('loc1.jpg') ? null : url.includes('trafficcam') ? new Response(new Uint8Array(9), { headers: { 'content-type': 'image/jpeg' } }) : null;
    });
    const near = async () => (await client(osintContract).cameras({ group: null, live: false, q: '', near: [10, 50], from: 0, count: 5 })).items.map((c) => c.point.title);
    expect(await near()).toEqual(['Trail 2', 'Trail 3']);
    expect(await near()).toEqual(['Trail 2', 'Trail 3']);
    expect(asked).toHaveLength(3); // nobody is asked twice
  });

  it('of two addresses in one line the first is taken', () => {
    const line = (urls: string) => LISTS.webcams.point(['node', '1', '50', '16', urls, 'Field'])!;
    expect(line('https://town.example/a.jpg;https://town.example/b.jpg')).toMatchObject({ kind: 'webcam', url: 'https://town.example/a.jpg', image: 'https://town.example/a.jpg' });
    expect(line('https://town.example/cam?a=1;b=2')).toMatchObject({ kind: 'webpage', url: 'https://town.example/cam?a=1;b=2', image: '' });
  });

  it('the Lithuanian grid lands where the town is', () => {
    // the middle of the grid, and the cathedral of Vilnius
    expect(fromLithuanianGrid(500_000, 0)).toEqual([24, 0]);
    const [lon, lat] = fromLithuanianGrid(582_990, 6_061_535);
    expect(Math.abs(lon - 25.2877)).toBeLessThan(0.01);
    expect(Math.abs(lat - 54.6858)).toBeLessThan(0.01);
  });

  it('a picture of the day before yesterday is not shown as what the camera sees', async () => {
    const url = 'https://trafficcam.calgary.ca/loc0.jpg';
    const shot = async (taken: string) => {
      const { ctx } = boot(() => new Response(new Uint8Array(8), { headers: { 'content-type': 'image/jpeg', 'last-modified': taken } }));
      const picture = await cameraPicture(ctx, url);
      app!.close();
      app = null;
      return picture?.at ?? null;
    };
    expect(await shot('Thu, 31 Dec 2026 11:58:00 GMT')).toBe('2026-12-31T11:58:00.000Z');
    expect(await shot('Tue, 29 Dec 2026 11:58:00 GMT')).toBeNull();
  });
});
