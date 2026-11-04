import { describe, expect, it } from 'vitest';
import { handleMatch, instagramHandle, pickSocial, socialHandles } from './social';

const page = `
  <footer>
    <a href="https://www.instagram.com/wix">Made with Wix</a>
    <a href="https://www.facebook.com/sharer/sharer.php?u=x">Share</a>
    <a href="https://instagram.com/pixelbyanna">site by Anna</a>
    <a href="https://www.instagram.com/sweetdreams_bakery/">Instagram</a>
    <a href="https://facebook.com/SweetDreamsBakeryNYC">Facebook</a>
  </footer>`;

describe('social links on a business site', () => {
  it('drops platform accounts and share buttons', () => {
    expect(socialHandles(page, 'instagram')).toEqual(['pixelbyanna', 'sweetdreams_bakery']);
    expect(socialHandles(page, 'facebook')).toEqual(['SweetDreamsBakeryNYC']);
  });

  it('drops booksy, print-on-demand and broken links like instagram.com/https or /o1', () => {
    const junk = '<a href="https://instagram.com/booksy_poland">b</a><a href="https://instagram.com/teepublic">t</a><a href="instagram.com/https://x">x</a><a href="https://instagram.com/o1/v/t51">o</a>';
    expect(socialHandles(junk, 'instagram')).toEqual([]);
  });

  it('takes the account that looks like the business, not the first one on the page', () => {
    const who = { name: 'Sweet Dreams Bakery', domain: 'https://sweetdreamsbakery.example/' };
    expect(pickSocial(page, 'instagram', who)).toEqual({ handle: 'sweetdreams_bakery', unsure: [] });
    expect(pickSocial(page, 'facebook', who)).toEqual({ handle: 'SweetDreamsBakeryNYC', unsure: [] });
  });

  it('an account that looks like neither the name nor the domain is not a contact, only a note to check', () => {
    const only = '<a href="https://instagram.com/pixelbyanna">site by Anna</a>';
    expect(pickSocial(only, 'instagram', { name: "Merriam's Cake", domain: 'https://merriamscake.example/' })).toEqual({ handle: '', unsure: ['pixelbyanna'] });
  });

  it('matches by the glued name, by the domain, or by a meaningful word of the name', () => {
    expect(handleMatch('merriamscake', { name: "Merriam's Cake" })).toBe(2);
    expect(handleMatch('mc_seattle', { name: "Merriam's Cake", domain: 'https://mcseattle.example' })).toBe(2);
    expect(handleMatch('studio.merriams', { name: "Merriam's Cake" })).toBe(1);
    expect(handleMatch('salonkasia', { name: 'Salon Fryzjerski Kasia' })).toBe(1);
    expect(handleMatch('bestsalon', { name: 'Salon Fryzjerski Kasia' })).toBe(0);
  });

  it('reads a handle written any way, and refuses platforms and broken links', () => {
    expect(instagramHandle('@oldink_austin')).toBe('oldink_austin');
    expect(instagramHandle('https://instagram.com/oldink_austin/')).toBe('oldink_austin');
    expect(instagramHandle('https://www.instagram.com/oldink_austin/?hl=en')).toBe('oldink_austin');
    expect(instagramHandle('instagram.com/https://www.instagram.com/x')).toBe('');
    expect(instagramHandle('squarespace')).toBe('');
    expect(instagramHandle('https://www.instagram.com/explore/locations/1')).toBe('');
  });
});
