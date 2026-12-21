import { describe, expect, it } from 'vitest';
import { classify, ownText } from './inbox';
import { mailText } from './mime-text';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64').replace(/.{40}/g, '$&\r\n');
const part = (type: string, encoding: string, body: string) => `Content-Type: ${type}\r\nContent-Transfer-Encoding: ${encoding}\r\n\r\n${body}`;
const multi = (kind: string, boundary: string, parts: string[]) => `Content-Type: multipart/${kind};\r\n\tboundary="${boundary}"\r\n\r\nold programs see this\r\n${parts.map((p) => `--${boundary}\r\n${p}\r\n`).join('')}--${boundary}--\r\n`;
const letter = (rest: string) => `From: Salon <kontakt@salon.example>\r\nSubject: Re: Strona\r\n${rest}`;

describe('the words of a raw message', () => {
  it('opens nested parts and decodes both encodings, an attachment left out', () => {
    const raw = letter(
      multi('mixed', 'out', [
        multi('alternative', 'in=1', [part('text/plain; charset=utf-8', 'base64', b64('Dzień dobry, proszę o więcej szczegółów na temat strony.')), part('text/html; charset="UTF-8"', 'quoted-printable', '<p>Dzie=C5=84 dobry,=\r\n prosz=C4=99</p>')]),
        `Content-Disposition: attachment; filename="a.txt"\r\n${part('text/plain', '7bit', 'not the letter')}`,
      ]),
    );
    expect(mailText(raw)).toEqual({ plain: 'Dzień dobry, proszę o więcej szczegółów na temat strony.', html: '<p>Dzień dobry, proszę</p>' });
  });

  it('reads an old Polish charset, a letter without headers of its own, one inside another and one cut short', () => {
    expect(mailText(letter(part('text/plain; charset=iso-8859-2', 'quoted-printable', 'dzi=EAkuj=EA'))).plain).toBe('dziękuję');
    expect(mailText(letter('\r\nplain words')).plain).toBe('plain words');
    expect(mailText(letter(part('text/plain; charset=x-nobody-knows', 'base64', b64('ok')))).plain).toBe('ok');
    expect(mailText(letter(multi('mixed', 'f', [`Content-Type: message/rfc822\r\n\r\n${part('text/plain; charset=utf-8', 'base64', b64('w środku'))}`]))).plain).toBe('w środku');
    const long = letter(multi('alternative', 'c', [part('text/plain; charset=utf-8', 'base64', b64('Zażółć gęślą jaźń. '.repeat(200)))]));
    expect(mailText(long.slice(0, 900)).plain).toMatch(/^Zażółć gęślą jaźń\. Zażółć/);
  });

  it('a refusal is understood however the mail program packed it', () => {
    const no = 'Nie, dziękujemy.\r\n\r\nW dniu 12.12.2026 o 10:00 Lulu pisze:\r\n> Dzień dobry, mogę dodać rezerwacje';
    const packed = [
      letter(part('text/plain; charset=utf-8', 'base64', b64(no))),
      letter(multi('alternative', 'x', [part('text/plain; charset=utf-8', 'base64', b64(no)), part('text/html; charset=utf-8', 'base64', b64('<p>Nie, dziękujemy.</p>'))])),
      letter(part('text/html; charset=utf-8', 'base64', b64('<div>Nie, dziękujemy.<br></div><blockquote>Dzień dobry, mogę dodać rezerwacje</blockquote>'))),
    ];
    for (const raw of packed) {
      const text = ownText(raw);
      expect(text).toBe('Nie, dziękujemy.');
      expect(classify({ from: 'kontakt@salon.example', subject: 'Re: Strona', text, raw })).toBe('optout');
    }
  });
});
