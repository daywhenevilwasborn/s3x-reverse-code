import { deflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { osintContract } from './contract';
import { judge } from './dossier/judge';
import { tellingPages, wordsOf } from './dossier/page';
import { recognise, registrable, subjectOf, validNip } from './dossier/recognise';
import { calm, parseDomain, parseKrs } from './dossier/registers';
import { airKind, parseGdacs, parseSmog } from './feeds/earth';
import { eventFiles, headline, parseEvents, unzipFirst } from './feeds/news';
import { joinRadars, parsePolish } from './feeds/radars';
import { degrees, megawatts, osmFacts, osmQuery, speedLimit } from './feeds/osm';
import { parsePlaylist, videoAllowed } from './feeds/live';
import { parseDelaware, parseHongKong, parseIceland, parseIowa, parseNewZealand, parseSpain, parseSydney, pictureAllowed } from './feeds/roads';
import { airCircle, parseCraft, splitAtDateLine } from './feeds/sky';
import { parseOutages } from './feeds/net';
import { LISTS, openPicture, stretchOf } from './world/lists';
import { askBox, CELLS_MAX, LAYER_IDS, LAYERS, snapBox } from './layers';

const NIP = '1234563218'; // a made-up number whose control digit is right
let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});
const json = (v: unknown, init?: ResponseInit) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' }, ...init });
type Answer = (url: string, init?: RequestInit) => Response | null;
const boot = (answer: Answer) => {
  app = createTestApp({ now: '2026-12-31T12:00:00.000Z' });
  app.http.handler = (async (url: string, init?: RequestInit) => answer(url, init) ?? new Response('', { status: 404 })) as never;
  return app.client(osintContract);
};

describe('osint: what was asked', () => {
  it('tells a site, a register number and a name apart', () => {
    expect(recognise('https://www.birchallco.pl/kontakt?x=1')).toEqual({ kind: 'site', host: 'birchallco.pl' });
    expect(recognise('sklep.firma.com.pl')).toEqual({ kind: 'site', host: 'sklep.firma.com.pl' });
    expect(recognise('0000012345')).toEqual({ kind: 'company', krs: '0000012345' });
    expect(recognise('KRS: 0000012345')).toEqual({ kind: 'company', krs: '0000012345' });
    expect(recognise('NIP 123-456-32-18')).toEqual({ kind: 'company', vat: { country: 'PL', number: NIP } });
    expect(recognise('DE 123456789')).toEqual({ kind: 'company', vat: { country: 'DE', number: '123456789' } });
    expect(recognise('Stolarnia Dębina sp. z o.o.')).toEqual({ kind: 'name', name: 'Stolarnia Dębina sp. z o.o.' });
    expect(recognise('lee@birchallco.pl').kind).toBe('name');
  });

  it('a tax number with a wrong control digit is not taken for one', () => {
    expect(validNip(NIP)).toBe(true);
    expect(validNip('1234563219')).toBe(false);
    expect(recognise('1234563219').kind).toBe('name');
  });

  it('the same firm asked in two ways is one subject', () => {
    expect(subjectOf(recognise('NIP 123-456-32-18'))).toEqual(subjectOf(recognise(`PL${NIP}`)));
    expect(subjectOf(recognise('http://birchallco.pl'))).toEqual(subjectOf(recognise('www.birchallco.pl/')));
  });

  it('knows which part of a name is bought, and which is lent by a platform', () => {
    expect(registrable('sklep.birchallco.pl')).toEqual({ root: 'birchallco.pl', platform: '' });
    expect(registrable('sklep.firma.com.pl')).toEqual({ root: 'firma.com.pl', platform: '' });
    expect(registrable('firma.co.uk')).toEqual({ root: 'firma.co.uk', platform: '' });
    expect(registrable('firma.pages.dev')).toEqual({ root: 'firma.pages.dev', platform: 'pages.dev' });
  });
});

describe('osint: what a site says of its owner', () => {
  const html = `<title>Meble &amp; drewno</title><script>var NIP = "NIP 5555555555"</script><body>Stolarnia sp. z o.o., NIP: 123-456-32-18, NIP 111-111-11-12, KRS: 0000012345
    <a href="mailto:Biuro@firma.com.pl">pisz</a> designer@agencja.pl logo@2x.png <a href="https://www.facebook.com/firma/">fb</a> <a href="https://www.facebook.com/sharer/x">share</a>
    <link href="/wp-content/x.css"><a href="/kontakt">Kontakt</a><a href="/regulamin.pdf">pdf</a><a href="/o-nas#team">o</a><a href="https://inna.pl/kontakt">inna</a></body>`;

  it('reads its numbers, its own mail and what it runs on', () => {
    const w = wordsOf(html, 'sklep.firma.com.pl');
    expect(w).toEqual({ title: 'Meble & drewno', nip: [NIP], krs: ['0000012345'], vat: [], mails: ['biuro@firma.com.pl'], social: ['https://www.facebook.com/firma'], tech: ['WordPress'] });
  });

  it('goes on to its contact page first and never to another site or a file', () => {
    expect(tellingPages(html, 'https://firma.com.pl/')).toEqual(['https://firma.com.pl/kontakt', 'https://firma.com.pl/o-nas']);
  });
});

const EXTRACT = {
  odpis: {
    naglowekA: { dataRejestracjiWKRS: '02.09.2016', dataOstatniegoWpisu: '05.11.2026' },
    dane: {
      dzial1: { danePodmiotu: { nazwa: 'STOLARNIA DĘBINA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ', identyfikatory: { nip: NIP } }, siedzibaIAdres: { adres: { nrDomu: '25A', kodPocztowy: '63-640', miejscowosc: 'GOLA', poczta: 'BRALIN' } }, kapital: { wysokoscKapitaluZakladowego: { wartosc: '50000,00', waluta: 'PLN' } } },
      dzial3: { wzmiankiOZlozonychDokumentach: { wzmiankaOZlozeniuRocznegoSprawozdaniaFinansowego: [{ dataZlozenia: '14.04.2024' }, { dataZlozenia: '21.06.2018' }] } },
      dzial4: {},
      dzial6: {},
    },
  },
};

describe('osint: the registers', () => {
  it('reads an extract of the court register: a village address, the newest report, no trouble', () => {
    const { facts, address, nip } = parseKrs(EXTRACT, '0000012345');
    const value = (key: string) => facts.find((f) => f.key === key)?.value;
    expect(address).toBe('Gola 25A, 63-640 Bralin');
    expect(nip).toBe(NIP);
    expect(value('company.name')).toBe('Stolarnia Dębina sp. z o.o.');
    expect(value('company.since')).toBe('2016-09-02');
    expect(value('company.capital')).toBe('50 000 PLN');
    expect(value('company.report')).toBe('2024-04-14');
    expect(value('company.trouble')).toBeUndefined();
    const sold = structuredClone(EXTRACT) as { odpis: { dane: Record<string, unknown> } };
    sold.odpis.dane['dzial6'] = { likwidacja: {} };
    expect(parseKrs(sold, '1').facts.find((f) => f.key === 'company.trouble')?.value).toBe('likwidacja');
  });

  it('shows the owner of a domain only when it is a company', () => {
    const rdap = (org: string) => ({ events: [{ eventAction: 'registration', eventDate: '2010-11-15T10:00:00Z' }], entities: [{ roles: ['registrant'], vcardArray: ['vcard', [['fn', {}, 'text', org]]] }] });
    expect(parseDomain(rdap('Firma sp. z o.o.'), 'birchallco.pl').map((f) => f.key)).toContain('domain.owner');
    expect(parseDomain(rdap('Jan Przykładowy'), 'birchallco.pl').map((f) => f.key)).not.toContain('domain.owner');
    expect(parseDomain(rdap('REDACTED FOR PRIVACY LLC'), 'birchallco.pl').map((f) => f.key)).not.toContain('domain.owner');
  });

  it('calms the capitals of the registers', () => {
    expect(calm('UL. WIERZBOWA 1B')).toBe('ul. Wierzbowa 1B');
    expect(calm('FIRMA SP. Z O.O.')).toBe('Firma sp. z o.o.');
  });
});

describe('osint: what the facts mean', () => {
  const now = new Date('2026-12-31T12:00:00Z');
  const f = (key: string, value: string) => ({ key, value, source: '', url: '' });
  const keys = (facts: ReturnType<typeof f>[], silent: string[] = []) => judge(facts, silent, now).map((x) => x.key);

  it('a register that did not answer gives no alarm', () => {
    expect(keys([], ['krs', 'vies', 'rdap'])).toEqual([]);
  });

  it('a young domain, no mail and nobody named are said; the worst stands first', () => {
    expect(keys([f('domain.created', '2026-12-08'), f('mail.none', '—'), f('site.url', 'https://a.example/')])).toEqual(['domainYoung', 'noMail', 'unnamed']);
    expect(judge([f('vat.active', 'PL1'), f('company.trouble', 'likwidacja')], [], now).map((x) => x.tone)).toEqual(['bad', 'good']);
  });

  it('a site that refuses programs is not a dead one, and a name that does not exist is worse than dead', () => {
    expect(keys([f('site.guarded', 'a.example')])).toEqual(['siteGuarded']);
    expect(keys([], ['site'])).toEqual(['siteDead']);
    expect(keys([f('dns.absent', 'a.example')], ['site', 'rdap'])).toEqual(['domainAbsent']);
  });

  it('an old firm without a report for years is noticed, a new one is not blamed for it', () => {
    expect(keys([f('company.since', '2016-01-01'), f('company.report', '2022-05-01')])).toEqual(['noReport', 'firmOld']);
    expect(keys([f('company.since', '2026-06-01')])).toEqual(['firmYoung']);
  });
});

describe('osint: the parts of the map', () => {
  it('neighbouring views ask for one box, and a very wide one only for its middle', () => {
    expect(snapBox([16.96, 51.02, 17.08, 51.13], 0.1)).toEqual([16.9, 51, 17.1, 51.2]);
    expect(askBox([16.96, 51.02, 17.08, 51.13], 0.1)).toEqual({ box: [16.9, 51, 17.1, 51.2], whole: true });
    const wide = askBox([-10, 40, 60, 60], 1);
    expect(wide.whole).toBe(false);
    expect(wide.box[2] - wide.box[0]).toBeLessThanOrEqual(CELLS_MAX);
    expect(airCircle([-10, 40, 60, 60]).miles).toBe(250);
  });

  it('every layer is described once', () => {
    expect(LAYERS.map((l) => l.id)).toEqual([...LAYER_IDS]);
  });

  it('a path over the 180th meridian is cut there', () => {
    expect(splitAtDateLine([[170, 0], [179, 1], [-178, 2], [-170, 3]]).map((p) => p.length)).toEqual([2, 2]);
  });
});

describe('osint: the sources', () => {
  it('aircraft: military and distress are told apart, a place on the ground does not move', () => {
    const now = Date.parse('2026-12-31T12:00:00Z');
    const craft = parseCraft({ ac: [{ hex: 'aa', flight: 'ONE ', lat: 1, lon: 2, gs: 100, track: 90, alt_baro: 10_000, dbFlags: 1, seen_pos: 5 }, { hex: 'bb', lat: 1, lon: 2, alt_baro: 'ground', gs: 9 }, { hex: 'cc', lat: 1, lon: 2, emergency: 'general' }, { hex: 'dd' }] }, now, false);
    expect(craft.map((c) => c.kind)).toEqual(['military', 'ground', 'emergency']);
    expect(craft[0]).toMatchObject({ title: 'ONE', at: '2026-12-31T11:59:55.000Z', course: 90 });
    expect(craft[1]!.speed).toBe(0);
  });

  it('OpenStreetMap: a camera looks where its tag says; a private owner is not named', () => {
    expect([degrees('NE'), degrees('30;210'), degrees('400'), degrees('')]).toEqual([45, 30, 40, null]);
    expect([megawatts('12 MW'), megawatts('1,5 GW'), megawatts('2.67')]).toEqual([12, 1500, null]);
    expect([megawatts('3500000 kWh'), megawatts('2.6 MWp')]).toEqual([null, 2.6]);
    const said = (tags: Record<string, string>) => osmFacts('cams', tags).filter(([, v]) => v);
    expect(said({ operator: 'Miasto' })).toEqual([['operator', 'Miasto']]);
    expect(said({ operator: 'Jan', 'operator:type': 'private' })).toEqual([]);
    expect(osmQuery('plates')).toContain('[out:csv(');
  });

  it('disasters that ended long ago are left out; one country is one outage', () => {
    const event = (id: number, todate: string) => ({ geometry: { type: 'Point', coordinates: [1, 2] }, properties: { eventtype: 'FL', eventid: id, name: 'Flood', alertlevel: 'Red', fromdate: '2026-12-01T00:00:00', todate } });
    expect(parseGdacs({ features: [event(1, '2026-12-30T00:00:00'), event(2, '2026-11-01T00:00:00'), event(1, '2026-12-30T00:00:00')] }, Date.parse('2026-12-31T12:00:00Z'))).toHaveLength(1);
    const outage = parseOutages({ data: [{ location: 'country/GE', location_name: 'Georgia', start: 1_798_000_000, duration: 7200, datasource: 'bgp', score: 50 }, { location: 'country/GE', location_name: 'Georgia', start: 1_798_000_000, duration: 60, datasource: 'ping-slash24', score: 5 }] });
    expect(outage).toHaveLength(1);
    expect(outage[0]!.facts).toEqual([['signal', 'BGP, ping'], ['lasted', '2 h']]);
  });

  it('air sensors: a broken or an indoor one is not shown', () => {
    const reading = (id: number, value: string, indoor = 0) => ({ timestamp: '2026-12-31 11:58:00', location: { id, latitude: '51.1', longitude: '17.0', indoor }, sensordatavalues: [{ value_type: 'P2', value }] });
    expect(parseSmog([reading(1, '8'), reading(1, '10'), reading(2, '999.9'), reading(3, '5', 1)]).map((r) => [r.id, r.fine, airKind(r.fine)])).toEqual([[1, 9, 'clean']]);
  });

  it('news: the file is unpacked, a headline is read off the address, one article is one mark', () => {
    const row = (id: string, code: string, mentions: string, url: string, place = '4', base = `${code}5`) => {
      const c = Array.from({ length: 61 }, () => '');
      Object.assign(c, { 0: id, 25: '1', 27: base, 28: code, 31: mentions, 51: place, 52: 'Lyon, France', 56: '45.7', 57: '4.8', 59: '20261231113000', 60: url });
      return c.join('\t');
    };
    const url = 'https://news.example/2026/farmers-block-the-main-bridge-88123.html';
    const table = [row('1', '14', '9', url), row('2', '14', '4', url), row('3', '19', '9', 'https://news.example/x', '1'), row('4', '05', '9', url), row('5', '18', '1', url), row('6', '18', '9', 'https://news.example/b', '4', '182')].join('\n');
    const name = Buffer.from('a.csv');
    const packed = deflateRawSync(Buffer.from(table));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt32LE(packed.length, 20);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt32LE(local.length + name.length + packed.length, 16);
    const found = parseEvents(unzipFirst(Buffer.concat([local, name, packed, dir, end])).toString('utf8'));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: 'protest', title: 'Farmers block the main bridge', at: '2026-12-31T11:30:00.000Z' });
    expect(headline('https://news.example/349661')).toBe('');
    expect(() => unzipFirst(Buffer.from('not a zip'))).toThrow();
    expect(eventFiles('1 a http://data.gdeltproject.org/gdeltv2/20261231000000.export.CSV.zip', 2)[1]).toContain('/20261230234500.export');
  });

  it('road cameras: each agency has its own form, and one out of order is left out', () => {
    const spain = '<ns2:payload><fse:device xsi:type="x" id="5"><fse:deviceUrl>https://etraffic.dgt.es/camarasEtraffic/5.jpg</fse:deviceUrl><loc:roadName>A-1</loc:roadName><loc:roadDestination>MADRID</loc:roadDestination><loc:province>Burgos</loc:province><loc:latitude>42.1</loc:latitude><loc:longitude>-3.7</loc:longitude></fse:device></ns2:payload>';
    expect(parseSpain(spain)).toMatchObject([{ id: 'es-5', lat: 42.1, lon: -3.7, title: 'A-1' }]);
    const zealand = (id: number, offline: boolean) => ({ id, description: 'Going north', imageUrl: `/camera/${id}.jpg`, latitude: -36.8, longitude: 174.7, name: 'SH1 Bridge ', offline, underMaintenance: false, region: { name: 'North' } });
    expect(parseNewZealand({ response: { camera: [zealand(7, false), zealand(8, true)] } })).toMatchObject([{ id: 'nz-7', lat: -36.8, lon: 174.7, title: 'SH1 Bridge' }]);
    expect(parseNewZealand('<response/>')).toEqual([]);
    expect(parseHongKong('<image-list><image><key>H1</key><district>Wan Chai</district><description>Road One [H1]</description><latitude>22.2</latitude><longitude>114.1</longitude><url>https://tdcctv.data.one.gov.hk/H1.JPG</url></image></image-list>')).toMatchObject([{ id: 'hk-H1', title: 'Road One' }]);
    expect(parseIceland([{ Myndavel: 'Heath', Vegheiti: 'Ring', Skyring: 'to the east', Slod: 'https://www.vegagerdin.is/vgdata/vefmyndavelar/heath_1.jpg', Breidd: 64, Lengd: -21 }])).toMatchObject([{ id: 'is-heath_1.jpg', lat: 64, lon: -21 }]);
    expect(parseSydney([{ id: 'a', eventType: 'liveCams', geometry: { coordinates: [151, -33] }, properties: { title: 'M1', view: 'north', href: 'https://webcams.transport.nsw.gov.au/livetraffic-webcams/cameras/m1.jpeg' } }, { id: 'b', eventType: 'roadwork' }])).toMatchObject([{ id: 'au-a', title: 'M1' }]);
  });

  it('a camera picture is asked only from the road agencies', async () => {
    expect(pictureAllowed('https://weathercam.digitraffic.fi/C0150200.jpg')).toBe(true);
    expect(pictureAllowed('https://cwwp2.dot.ca.gov/data/d7/cctv/image/a/a.jpg')).toBe(true);
    expect(pictureAllowed('https://etraffic.dgt.es/camarasEtraffic/1010.jpg')).toBe(true);
    for (const bad of ['https://etraffic.dgt.es/other/1010.jpg', 'http://weathercam.digitraffic.fi/C1.jpg', 'https://weathercam.digitraffic.fi.evil.example/C1.jpg', 'https://127.0.0.1/a.jpg', 'https://u:p@cwwp2.dot.ca.gov/data/d7/cctv/image/a.jpg', 'https://s3-eu-west-1.amazonaws.com/other/a.jpg']) expect(pictureAllowed(bad)).toBe(false);
    const asked: string[] = [];
    const osint = boot((url) => {
      asked.push(url);
      return new Response('x', { headers: { 'content-type': 'image/jpeg', 'last-modified': 'Thu, 31 Dec 2026 11:50:00 GMT' } });
    });
    // no list names it: the lists are read, the address itself is not
    expect(await osint.picture({ url: 'https://evil.example/a.jpg' })).toBeNull();
    expect(asked.some((u) => u.includes('evil'))).toBe(false);
    expect(await osint.picture({ url: 'https://weathercam.digitraffic.fi/C0150200.jpg' })).toMatchObject({ type: 'image/jpeg', at: '2026-12-31T11:50:00.000Z' });
  });
});

describe('osint: live cameras', () => {
  const HOST = 'https://video.iowadot.gov/hls/town/cam1';
  const seconds = (n: number, from: number, extra = '') => `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:${from}\n${extra}${Array.from({ length: n }, (_, i) => `#EXTINF:2.0,\ns${from + i}.mp4`).join('\n')}\n`;
  const video = (bytes: string) => new Response(bytes, { headers: { 'content-type': 'video/mp4' } });

  it('reads a list of streams and a list of pieces', () => {
    const outer = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="avc1.4d0029"\nstream.m3u8?s=1\n';
    expect(parsePlaylist(outer, `${HOST}/playlist.m3u8`).inner).toEqual({ url: `${HOST}/stream.m3u8?s=1`, coding: 'avc1.4d0029' });
    const inner = parsePlaylist(seconds(2, 7, '#EXT-X-MAP:URI="init.mp4"\n'), `${HOST}/stream.m3u8`);
    expect(inner.init).toBe(`${HOST}/init.mp4`);
    expect(inner.parts).toEqual([{ seq: 7, url: `${HOST}/s7.mp4`, seconds: 2 }, { seq: 8, url: `${HOST}/s8.mp4`, seconds: 2 }]);
    expect(() => parsePlaylist('<html>', HOST)).toThrow();
  });

  it('opens nothing but the video of the agencies', () => {
    for (const good of [`${HOST}/playlist.m3u8`, 'https://video.deldot.gov:443/live/KCAM001.stream/playlist.m3u8', 'https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/00001.01.mp4']) expect(videoAllowed(good)).toBe(true);
    for (const bad of ['http://video.iowadot.gov/hls/town/cam1/playlist.m3u8', 'https://video.iowadot.gov/admin/list.m3u8', 'https://video.iowadot.gov/hls/../secret/x/y.m3u8', 'https://video.iowadot.gov.evil.example/hls/a/b/c.m3u8', 'https://s3-eu-west-1.amazonaws.com/other/1.mp4', 'https://u:p@video.iowadot.gov/hls/town/cam1/playlist.m3u8', 'https://127.0.0.1/hls/a/b/c.m3u8']) expect(videoAllowed(bad)).toBe(false);
  });

  it('gives a viewer the newest pieces, then only what is new, and starts anew when the camera did', async () => {
    let list = seconds(6, 10, '#EXT-X-MAP:URI="init.mp4"\n');
    const asked: string[] = [];
    const osint = boot((url) => {
      asked.push(url);
      if (url.endsWith('playlist.m3u8')) return new Response('#EXTM3U\n#EXT-X-STREAM-INF:CODECS="avc1.4d0029"\nstream.m3u8\n');
      return url.endsWith('stream.m3u8') ? new Response(list) : video(url.split('/').at(-1)!);
    });
    const url = `${HOST}/playlist.m3u8`;
    const text = (b64: string) => Buffer.from(b64, 'base64').toString();
    const first = await osint.live({ url, after: -1 });
    if (first?.kind !== 'stream') throw new Error('no stream');
    expect([first.type, first.start, text(first.init!), first.parts.map(text), first.next]).toEqual(['video/mp4; codecs="avc1.4d0029"', true, 'init.mp4', ['s13.mp4', 's14.mp4', 's15.mp4'], 15]);
    list = seconds(6, 11, '#EXT-X-MAP:URI="init.mp4"\n');
    const second = await osint.live({ url, after: 15 });
    expect(second).toMatchObject({ start: false, init: null, next: 16, run: first.run });
    expect(await osint.live({ url, after: 16 })).toMatchObject({ parts: [], next: 16 });
    // the address of the stream was asked for once
    expect(asked.filter((u) => u.endsWith('playlist.m3u8'))).toHaveLength(1);
    list = seconds(3, 0, '#EXT-X-MAP:URI="init.mp4"\n');
    expect(await osint.live({ url, after: 16 })).toMatchObject({ start: true, next: 2 });
  });

  it('a list that leads elsewhere is not followed, and a silent camera is null', async () => {
    const asked: string[] = [];
    const osint = boot((url) => {
      asked.push(url);
      return url.endsWith('playlist.m3u8') ? new Response('#EXTM3U\n#EXTINF:2,\nhttps://evil.example/a.mp4\n') : null;
    });
    expect(await osint.live({ url: `${HOST}/playlist.m3u8`, after: -1 })).toBeNull();
    expect(await osint.live({ url: 'https://evil.example/a.m3u8', after: -1 })).toBeNull();
    expect(asked.some((u) => u.includes('evil'))).toBe(false);
  });

  it('the wall mixes the agencies, finds by words and by nearness, and leaves out who is silent', async () => {
    const iowa = (id: number, live: boolean, lat: number) => ({ attributes: { FID: id, Desc_: `I-${id} bridge`, ImageURL: `https://atmsqf.iowadot.gov/snapshots/Public/${id}.jpg`, VideoURL: live ? `https://video.iowadot.gov/hls/town/cam${id}/playlist.m3u8` : null, latitude: lat, longitude: -93 } });
    const iowaList = { features: [iowa(1, true, 41), iowa(2, false, 42), iowa(3, true, 43)] };
    const delaware = { videoCameras: [{ id: 'K1', title: 'Main St', county: 'Kent', lat: 39, lon: -75, enabled: true, status: 'Active', urls: { m3u8s: 'https://video.deldot.gov:443/live/K1.stream/playlist.m3u8' } }, { id: 'K2', title: 'x', lat: 39, lon: -75, enabled: true, status: 'Unavailable', urls: {} }] };
    expect(parseIowa(iowaList).map((p) => !!p.video)).toEqual([true, false, true]);
    expect(parseDelaware(delaware).map((p) => p.id)).toEqual(['dlw-K1']);
    const osint = boot((url) => (url.includes('arcgis') ? json(iowaList) : url.includes('deldot.gov/json') ? json(delaware) : url.includes('/snapshots/') ? new Response(new Uint8Array(9), { headers: { 'content-type': 'image/jpeg' } }) : null));
    const ask = { group: null, live: false, q: '', near: null, from: 0, count: 12 };
    const all = await osint.cameras(ask);
    expect(all.total).toBe(4);
    expect(new Set(all.items.slice(0, 2).map((c) => c.group))).toEqual(new Set(['iowa', 'delaware']));
    expect(all.groups).toEqual([{ id: 'iowa', count: 3, live: 2 }, { id: 'delaware', count: 1, live: 1 }]);
    expect((await osint.cameras({ ...ask, q: 'i-2 BRIDGE' })).items.map((c) => c.point.id)).toEqual(['ia-2']);
    expect((await osint.cameras({ ...ask, near: [-93, 43] })).items.map((c) => c.point.id)).toEqual(['ia-3', 'ia-2', 'ia-1', 'dlw-K1']);
    expect((await osint.cameras({ ...ask, live: true })).items).toHaveLength(3);
    expect(await osint.live({ url: 'https://video.deldot.gov:443/live/K1.stream/playlist.m3u8', after: -1 })).toBeNull();
    expect((await osint.cameras({ ...ask, live: true })).items.map((c) => c.group)).toEqual(['iowa', 'iowa']);
  });

  it('the official Polish list stands over the marks of people, in either encoding, and takes their speed limits', () => {
    const head = 'Rodzaj urządzenia;Gmina;Powiat;Województwo;Miejscowość;Ulica i numer posesji;Nr drogi;Km drogi;Hm drogi;Kategoria drogi;kod lokalizacji;Typ urządzenia;Numer seryjny;Długość odcinka kierunek P-T [m];Długość odcinka kierunek T-P[m];Szerokość geograficzna - początek;Długość geograficzna - początek;Szerokość geograficzna - koniec;Długość geograficzna - koniec';
    const rows = ['punktowe;G;p;W;Dębina;Polna | Leśna ;8;1;2;DK;X.1;T;s1;;;51,5;17,5;;', 'odcinkowy pomiar prędkości;G;p;W;Dębina; ;A9;1;2;DK;X.2;T;s2;2615,8;;51,6;17,6;51,7;17,7', 'odcinkowy pomiar prędkości;G;p;W;Dębina; ;A9;1;2;DK;X.2;T;s3;2615,8;;51,6;17,6;51,7;17,7', 'czerwone światło;G;p;W;Dębina;Rynek;;;;DG;X.3;T;s4;;;;;;'];
    const file = new TextEncoder().encode([head, ...rows].join('\r\n'));
    const list = parsePolish(file);
    expect(list).toMatchObject([{ code: 'X.1', kind: 'radar', lat: 51.5, road: 'DK8', street: 'Polna Leśna', to: null }, { code: 'X.2', kind: 'section', road: 'A9', to: [51.7, 17.7], length: 2615.8 }]);
    const joined = joinRadars('node|1|51.5005|17.5005|50|\nnode|2|51.52|17.5|70|\nnode|3|10|10|30|\n', list).trim().split('\n');
    expect(joined.map((l) => l.split('|').slice(0, 5).join('|'))).toEqual(['node|2|51.52|17.5|70', 'node|3|10|10|30', 'pl|X.1|51.5|17.5|50', 'pl|X.2|51.6|17.6|']);
    expect(LISTS.radars.point(joined[3]!.split('|'))).toMatchObject({ kind: 'section', title: 'Dębina, A9', facts: [['stretch', '2.6 km'], ['city', 'Dębina, A9'], ['operator', 'GITD']] });
    expect(stretchOf('radars', joined[3]!.split('|'))).toEqual([[[17.6, 51.6], [17.7, 51.7]]]);
    expect(() => parsePolish(new TextEncoder().encode('a;b\n1;2'))).toThrow();
  });

  it('a webcam is looked through only when its address is a picture of a named place', () => {
    expect(openPicture('https://town.example/cam/now.jpg?x=1')).toBe('https://town.example/cam/now.jpg?x=1');
    for (const bad of ['https://town.example/cam/', 'http://203.0.113.5/now.jpg', 'http://203.0.113.5:8080/now.jpg', 'https://u:p@town.example/now.jpg', 'https://a.example/1.jpg;https://a.example/2.jpg', 'nothing']) expect(openPicture(bad)).toBe('');
    expect(['50', '35 mph', 'signals', ''].map(speedLimit)).toEqual(['50 km/h', '35 mph', '', '']);
  });
});

describe('osint: the layers', () => {
  const quake = { features: [{ id: 'q1', properties: { mag: 6, place: 'far away', time: Date.parse('2026-12-31T11:00:00Z') }, geometry: { coordinates: [10, 20, 5] } }] };

  it('answers from memory while fresh, and with the last points when the source goes silent', async () => {
    let asked = 0;
    let up = true;
    const osint = boot((url) => (url.includes('usgs') ? ((asked += 1), up ? json(quake) : new Response('', { status: 500 })) : null));
    const first = await osint.layer({ id: 'quakes' });
    expect(first.points.map((p) => p.id)).toEqual(['eq-q1']);
    await osint.layer({ id: 'quakes' });
    expect(asked).toBe(2); // two lists of the source, once
    up = false;
    app!.clock.advanceMinutes(10);
    expect((await osint.layer({ id: 'quakes' })).at).toBe(first.at);
    expect((await osint.states()).find((s) => s.id === 'quakes')).toMatchObject({ count: 1, error: 'earthquake.usgs.gov: HTTP 500' });
  });

  it('a source that said «too many» is left alone for half an hour', async () => {
    let asked = 0;
    const osint = boot((url) => (url.includes('ioda') ? ((asked += 1), new Response('', { status: 429 })) : null));
    await expect(osint.layer({ id: 'outages' })).rejects.toThrow();
    app!.clock.advanceMinutes(5);
    await expect(osint.layer({ id: 'outages' })).rejects.toThrow();
    expect(asked).toBe(1);
    app!.clock.advanceMinutes(30);
    await expect(osint.layer({ id: 'outages' })).rejects.toThrow();
    expect(asked).toBe(2);
  });

  it('«Сейчас» stands on the sources that answered', async () => {
    const osint = boot((url) => (url.includes('usgs') ? json(quake) : null));
    expect((await osint.now()).map((n) => [n.layer, n.point.id])).toEqual([['quakes', 'eq-q1']]);
  });

  it('our leads stand on the map by town', async () => {
    const osint = boot(() => null);
    const add = app!.ctx.db.prepare("INSERT INTO leads (name, channel, contact, city, language, status, search_text, created_at, updated_at) VALUES (?, 'email', '', ?, 'en', ?, '', '2026-12-01', '2026-12-01')");
    add.run('One', 'Austin, TX', 'new');
    add.run('Two', 'Austin, TX', 'replied');
    add.run('Three', 'Nowhere, ZZ', 'new');
    const { points } = await osint.layer({ id: 'firms' });
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({ title: 'Austin, TX', facts: [['total', '2'], ['waiting', '1'], ['written', '0'], ['replied', '1']] });
  });
});

describe('osint: the dossiers', () => {
  const answer: Answer = (url) => {
    if (url.includes('api-krs')) return json(EXTRACT);
    if (url.includes('vies')) return json({ isValid: true, name: 'STOLARNIA DĘBINA', address: 'GOLA 25A' });
    // the map does not know the house and offers a village of the same name with another postcode
    if (url.includes('nominatim')) {
      if (!url.includes('countrycodes=pl')) return json([{ display_name: 'Gola, Hrvatska', lon: '17.0', lat: '46.2' }]);
      return url.includes('25A') ? json([{ display_name: 'Gola, 46-317, Polska', lon: '18.4', lat: '51.1' }]) : json([{ display_name: 'Bralin, 63-640, Polska', lon: '18.0', lat: '51.2' }]);
    }
    return null;
  };

  it('a firm by its number: the facts, the verdict and its place, under its own postcode', async () => {
    const osint = boot(answer);
    expect((await osint.layer({ id: 'cases' })).points).toEqual([]);
    const c = await osint.investigate({ query: 'KRS 0000012345' });
    expect(c).toMatchObject({ kind: 'company', query: 'KRS 0000012345', title: 'Stolarnia Dębina sp. z o.o.', lon: 18, lat: 51.2 });
    expect(c.flags.map((x) => x.key)).toEqual(['noReport', 'firmOld', 'vatOn']);
    expect((await osint.layer({ id: 'cases' })).points[0]).toMatchObject({ id: `case-${c.id}`, title: c.title });
  });

  it('looking again keeps the note and makes no second case', async () => {
    const osint = boot(answer);
    const first = await osint.investigate({ query: '0000012345' });
    await osint.note({ id: first.id, note: 'call them in May' });
    const again = await osint.recheck({ id: first.id });
    expect(again).toMatchObject({ id: first.id, note: 'call them in May' });
    expect(await osint.cases()).toHaveLength(1);
    await osint.remove({ id: first.id });
    expect(await osint.cases()).toEqual([]);
    await expect(osint.openCase({ id: first.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('when nothing answers the case says who was silent instead of accusing the firm', async () => {
    const osint = boot(() => new Response('', { status: 500 }));
    const c = await osint.investigate({ query: 'KRS 0000012345' });
    expect(c.silent).toContain('krs');
    expect(c.flags).toEqual([]);
  });
});
