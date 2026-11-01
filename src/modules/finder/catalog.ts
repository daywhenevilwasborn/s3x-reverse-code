/** Where the lead finder can look (US cities by state) and what it can look for. Pure data, used by both halves. */

export interface FinderCity {
  name: string;
  lat: number;
  lon: number;
}

export interface FinderState {
  code: string;
  name: string;
  /** position on the tile map */
  row: number;
  col: number;
  cities: FinderCity[];
  /** unset = the United States */
  country?: 'PL';
}

const c = (name: string, lat: number, lon: number): FinderCity => ({ name, lat, lon });

export const STATES: FinderState[] = [
  { code: 'AK', name: 'Alaska', row: 0, col: 0, cities: [c('Anchorage', 61.22, -149.9)] },
  { code: 'ME', name: 'Maine', row: 0, col: 10, cities: [c('Portland', 43.66, -70.26)] },
  { code: 'WI', name: 'Wisconsin', row: 1, col: 5, cities: [c('Milwaukee', 43.04, -87.91), c('Madison', 43.07, -89.4)] },
  { code: 'VT', name: 'Vermont', row: 1, col: 9, cities: [c('Burlington', 44.48, -73.21)] },
  { code: 'NH', name: 'New Hampshire', row: 1, col: 10, cities: [c('Manchester', 42.99, -71.46)] },
  { code: 'WA', name: 'Washington', row: 2, col: 0, cities: [c('Seattle', 47.61, -122.33), c('Spokane', 47.66, -117.43)] },
  { code: 'ID', name: 'Idaho', row: 2, col: 1, cities: [c('Boise', 43.62, -116.2)] },
  { code: 'MT', name: 'Montana', row: 2, col: 2, cities: [c('Billings', 45.78, -108.5), c('Missoula', 46.87, -113.99)] },
  { code: 'ND', name: 'North Dakota', row: 2, col: 3, cities: [c('Fargo', 46.88, -96.79)] },
  { code: 'MN', name: 'Minnesota', row: 2, col: 4, cities: [c('Minneapolis', 44.98, -93.27)] },
  { code: 'IL', name: 'Illinois', row: 2, col: 5, cities: [c('Chicago', 41.88, -87.63), c('Springfield', 39.8, -89.64)] },
  { code: 'MI', name: 'Michigan', row: 2, col: 6, cities: [c('Detroit', 42.33, -83.05), c('Grand Rapids', 42.96, -85.67)] },
  { code: 'NY', name: 'New York', row: 2, col: 8, cities: [c('New York', 40.71, -74.01), c('Brooklyn', 40.68, -73.95), c('Buffalo', 42.89, -78.88)] },
  { code: 'MA', name: 'Massachusetts', row: 2, col: 9, cities: [c('Boston', 42.36, -71.06), c('Worcester', 42.26, -71.8)] },
  { code: 'OR', name: 'Oregon', row: 3, col: 0, cities: [c('Portland', 45.52, -122.68), c('Eugene', 44.05, -123.09)] },
  { code: 'NV', name: 'Nevada', row: 3, col: 1, cities: [c('Las Vegas', 36.17, -115.14), c('Reno', 39.53, -119.81)] },
  { code: 'WY', name: 'Wyoming', row: 3, col: 2, cities: [c('Cheyenne', 41.14, -104.82)] },
  { code: 'SD', name: 'South Dakota', row: 3, col: 3, cities: [c('Sioux Falls', 43.55, -96.73)] },
  { code: 'IA', name: 'Iowa', row: 3, col: 4, cities: [c('Des Moines', 41.59, -93.62)] },
  { code: 'IN', name: 'Indiana', row: 3, col: 5, cities: [c('Indianapolis', 39.77, -86.16)] },
  { code: 'OH', name: 'Ohio', row: 3, col: 6, cities: [c('Columbus', 39.96, -83.0), c('Cleveland', 41.5, -81.69), c('Cincinnati', 39.1, -84.51)] },
  { code: 'PA', name: 'Pennsylvania', row: 3, col: 7, cities: [c('Philadelphia', 39.95, -75.17), c('Pittsburgh', 40.44, -79.99)] },
  { code: 'NJ', name: 'New Jersey', row: 3, col: 8, cities: [c('Newark', 40.74, -74.17), c('Jersey City', 40.73, -74.06)] },
  { code: 'CT', name: 'Connecticut', row: 3, col: 9, cities: [c('Hartford', 41.76, -72.69), c('New Haven', 41.31, -72.92)] },
  { code: 'RI', name: 'Rhode Island', row: 3, col: 10, cities: [c('Providence', 41.82, -71.41)] },
  { code: 'CA', name: 'California', row: 4, col: 0, cities: [c('Los Angeles', 34.05, -118.24), c('San Diego', 32.72, -117.16), c('San Francisco', 37.77, -122.42), c('Sacramento', 38.58, -121.49)] },
  { code: 'UT', name: 'Utah', row: 4, col: 1, cities: [c('Salt Lake City', 40.76, -111.89)] },
  { code: 'CO', name: 'Colorado', row: 4, col: 2, cities: [c('Denver', 39.74, -104.99), c('Boulder', 40.01, -105.27), c('Colorado Springs', 38.83, -104.82)] },
  { code: 'NE', name: 'Nebraska', row: 4, col: 3, cities: [c('Omaha', 41.26, -95.93)] },
  { code: 'MO', name: 'Missouri', row: 4, col: 4, cities: [c('Kansas City', 39.1, -94.58), c('St. Louis', 38.63, -90.2)] },
  { code: 'KY', name: 'Kentucky', row: 4, col: 5, cities: [c('Louisville', 38.25, -85.76), c('Lexington', 38.04, -84.5)] },
  { code: 'WV', name: 'West Virginia', row: 4, col: 6, cities: [c('Charleston', 38.35, -81.63)] },
  { code: 'VA', name: 'Virginia', row: 4, col: 7, cities: [c('Richmond', 37.54, -77.44), c('Virginia Beach', 36.85, -75.98)] },
  { code: 'MD', name: 'Maryland', row: 4, col: 8, cities: [c('Baltimore', 39.29, -76.61)] },
  { code: 'DE', name: 'Delaware', row: 4, col: 9, cities: [c('Wilmington', 39.74, -75.55)] },
  { code: 'AZ', name: 'Arizona', row: 5, col: 1, cities: [c('Phoenix', 33.45, -112.07), c('Tucson', 32.22, -110.97), c('Scottsdale', 33.49, -111.93)] },
  { code: 'NM', name: 'New Mexico', row: 5, col: 2, cities: [c('Albuquerque', 35.08, -106.65), c('Santa Fe', 35.69, -105.94)] },
  { code: 'KS', name: 'Kansas', row: 5, col: 3, cities: [c('Wichita', 37.69, -97.34), c('Overland Park', 38.98, -94.67)] },
  { code: 'AR', name: 'Arkansas', row: 5, col: 4, cities: [c('Little Rock', 34.75, -92.29), c('Fayetteville', 36.06, -94.16)] },
  { code: 'TN', name: 'Tennessee', row: 5, col: 5, cities: [c('Nashville', 36.16, -86.78), c('Memphis', 35.15, -90.05), c('Knoxville', 35.96, -83.92)] },
  { code: 'NC', name: 'North Carolina', row: 5, col: 6, cities: [c('Charlotte', 35.23, -80.84), c('Raleigh', 35.78, -78.64), c('Asheville', 35.6, -82.55)] },
  { code: 'SC', name: 'South Carolina', row: 5, col: 7, cities: [c('Charleston', 32.78, -79.93), c('Greenville', 34.85, -82.4)] },
  { code: 'DC', name: 'Washington DC', row: 5, col: 8, cities: [c('Washington', 38.91, -77.04)] },
  { code: 'OK', name: 'Oklahoma', row: 6, col: 3, cities: [c('Oklahoma City', 35.47, -97.52), c('Tulsa', 36.15, -95.99)] },
  { code: 'LA', name: 'Louisiana', row: 6, col: 4, cities: [c('New Orleans', 29.95, -90.07), c('Baton Rouge', 30.45, -91.15)] },
  { code: 'MS', name: 'Mississippi', row: 6, col: 5, cities: [c('Jackson', 32.3, -90.18)] },
  { code: 'AL', name: 'Alabama', row: 6, col: 6, cities: [c('Birmingham', 33.52, -86.81), c('Huntsville', 34.73, -86.59)] },
  { code: 'GA', name: 'Georgia', row: 6, col: 7, cities: [c('Atlanta', 33.75, -84.39), c('Savannah', 32.08, -81.09)] },
  { code: 'HI', name: 'Hawaii', row: 7, col: 0, cities: [c('Honolulu', 21.31, -157.86)] },
  { code: 'TX', name: 'Texas', row: 7, col: 3, cities: [c('Austin', 30.27, -97.74), c('Houston', 29.76, -95.37), c('Dallas', 32.78, -96.8), c('San Antonio', 29.42, -98.49)] },
  { code: 'FL', name: 'Florida', row: 7, col: 8, cities: [c('Miami', 25.77, -80.19), c('Tampa', 27.95, -82.46), c('Orlando', 28.54, -81.38), c('Jacksonville', 30.33, -81.66)] },

  // Poland: the voivodeships on the same kind of tile map (Małopolskie is MP so it does not clash with Massachusetts)
  { code: 'ZP', name: 'Zachodniopomorskie', country: 'PL', row: 0, col: 0, cities: [c('Szczecin', 53.43, 14.55), c('Koszalin', 54.19, 16.17)] },
  { code: 'PM', name: 'Pomorskie', country: 'PL', row: 0, col: 1, cities: [c('Gdańsk', 54.35, 18.65), c('Gdynia', 54.52, 18.53), c('Słupsk', 54.46, 17.03)] },
  { code: 'WN', name: 'Warmińsko-Mazurskie', country: 'PL', row: 0, col: 3, cities: [c('Olsztyn', 53.78, 20.49), c('Elbląg', 54.16, 19.4), c('Ełk', 53.82, 22.36)] },
  { code: 'KP', name: 'Kujawsko-Pomorskie', country: 'PL', row: 1, col: 1, cities: [c('Bydgoszcz', 53.12, 18.01), c('Toruń', 53.01, 18.6)] },
  { code: 'MZ', name: 'Mazowieckie', country: 'PL', row: 1, col: 2, cities: [c('Warszawa', 52.23, 21.01), c('Radom', 51.4, 21.15), c('Płock', 52.55, 19.7)] },
  { code: 'PD', name: 'Podlaskie', country: 'PL', row: 1, col: 3, cities: [c('Białystok', 53.13, 23.16), c('Suwałki', 54.1, 22.93)] },
  { code: 'LB', name: 'Lubuskie', country: 'PL', row: 2, col: 0, cities: [c('Zielona Góra', 51.94, 15.51), c('Gorzów Wielkopolski', 52.74, 15.24)] },
  { code: 'WP', name: 'Wielkopolskie', country: 'PL', row: 2, col: 1, cities: [c('Poznań', 52.41, 16.93), c('Kalisz', 51.76, 18.09), c('Konin', 52.22, 18.25)] },
  { code: 'LD', name: 'Łódzkie', country: 'PL', row: 2, col: 2, cities: [c('Łódź', 51.76, 19.46), c('Piotrków Trybunalski', 51.41, 19.7)] },
  { code: 'LU', name: 'Lubelskie', country: 'PL', row: 2, col: 3, cities: [c('Lublin', 51.25, 22.57), c('Zamość', 50.72, 23.25)] },
  { code: 'DS', name: 'Dolnośląskie', country: 'PL', row: 3, col: 0, cities: [c('Wrocław', 51.11, 17.04), c('Wałbrzych', 50.77, 16.28), c('Legnica', 51.21, 16.16)] },
  { code: 'OP', name: 'Opolskie', country: 'PL', row: 3, col: 1, cities: [c('Opole', 50.67, 17.93)] },
  { code: 'SL', name: 'Śląskie', country: 'PL', row: 3, col: 2, cities: [c('Katowice', 50.26, 19.02), c('Gliwice', 50.29, 18.67), c('Bielsko-Biała', 49.82, 19.06), c('Częstochowa', 50.81, 19.12)] },
  { code: 'SK', name: 'Świętokrzyskie', country: 'PL', row: 3, col: 3, cities: [c('Kielce', 50.87, 20.63)] },
  { code: 'MP', name: 'Małopolskie', country: 'PL', row: 4, col: 2, cities: [c('Kraków', 50.06, 19.94), c('Tarnów', 50.01, 20.99), c('Nowy Sącz', 49.62, 20.7)] },
  { code: 'PK', name: 'Podkarpackie', country: 'PL', row: 4, col: 3, cities: [c('Rzeszów', 50.04, 22.0), c('Przemyśl', 49.78, 22.77)] },
];

export type Country = 'US' | 'PL';
export const countryOf = (state: FinderState): Country => state.country ?? 'US';

export const cityKey = (city: FinderCity, state: FinderState): string => `${city.name}, ${state.code}`;

/** A search box around a city centre (about 15 km each way). */
export function cityBox(city: FinderCity): [number, number, number, number] {
  const dLat = 0.13;
  const dLon = 0.15 / Math.cos((city.lat * Math.PI) / 180);
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return [r(city.lat - dLat), r(city.lon - dLon), r(city.lat + dLat), r(city.lon + dLon)];
}

export function findCity(key: string): { city: FinderCity; state: FinderState } | undefined {
  for (const state of STATES) {
    for (const city of state.cities) if (cityKey(city, state) === key) return { city, state };
  }
  return undefined;
}

export interface FinderNiche {
  id: string;
  ru: string;
  /** how the lead's niche is written (outreach is in English) */
  lead: string;
  /** the same in Polish, for leads found in Poland */
  pl: string;
  /** OpenStreetMap filters */
  osm: string[];
  /** whether a missing online booking is a reason to pitch */
  booking: boolean;
}

export const NICHES: FinderNiche[] = [
  { id: 'tattoo', ru: 'Тату-студии', lead: 'tattoo studio', pl: 'studio tatuażu', osm: ['["shop"="tattoo"]'], booking: true },
  { id: 'barber', ru: 'Барберы', lead: 'barbershop', pl: 'barber', osm: ['["shop"="hairdresser"]["name"~"barber",i]', '["shop"="barber"]', '["shop"="hairdresser"]["barber"="yes"]'], booking: true },
  { id: 'salon', ru: 'Салоны красоты', lead: 'hair salon', pl: 'salon fryzjerski', osm: ['["shop"="hairdresser"]'], booking: true },
  { id: 'cafe', ru: 'Кофейни и кафе', lead: 'cafe', pl: 'kawiarnia', osm: ['["amenity"="cafe"]'], booking: false },
  { id: 'yoga', ru: 'Йога и пилатес', lead: 'yoga / pilates studio', pl: 'studio jogi / pilatesu', osm: ['["sport"="yoga"]', '["sport"="pilates"]', '["leisure"="fitness_centre"]["name"~"yoga|pilates|barre",i]'], booking: true },
  { id: 'photographer', ru: 'Фотографы', lead: 'photographer', pl: 'fotograf', osm: ['["craft"="photographer"]', '["shop"="photo_studio"]', '["office"="photographer"]'], booking: true },
  { id: 'dentist', ru: 'Стоматологии', lead: 'dentist', pl: 'gabinet stomatologiczny', osm: ['["amenity"="dentist"]'], booking: true },
  { id: 'florist', ru: 'Цветочные', lead: 'florist', pl: 'kwiaciarnia', osm: ['["shop"="florist"]'], booking: false },
  { id: 'bakery', ru: 'Пекарни', lead: 'bakery', pl: 'piekarnia / cukiernia', osm: ['["shop"="bakery"]'], booking: false },
  { id: 'auto', ru: 'Автосервисы', lead: 'auto repair shop', pl: 'warsztat samochodowy', osm: ['["shop"="car_repair"]'], booking: false },
  { id: 'grooming', ru: 'Груминг', lead: 'pet groomer', pl: 'salon groomerski', osm: ['["shop"="pet_grooming"]'], booking: true },
  { id: 'brewery', ru: 'Крафт-пивоварни', lead: 'craft brewery', pl: 'browar rzemieślniczy', osm: ['["craft"="brewery"]', '["microbrewery"="yes"]'], booking: false },
  { id: 'law', ru: 'Юристы', lead: 'law office', pl: 'kancelaria prawna', osm: ['["office"="lawyer"]'], booking: false },
  { id: 'realestate', ru: 'Недвижимость', lead: 'real estate agency', pl: 'biuro nieruchomości', osm: ['["office"="estate_agent"]'], booking: false },
  { id: 'beauty', ru: 'Косметологи и ногти', lead: 'beauty studio', pl: 'gabinet kosmetyczny', osm: ['["shop"="beauty"]'], booking: true },
  { id: 'physio', ru: 'Физио и массаж', lead: 'physiotherapy / massage', pl: 'gabinet fizjoterapii', osm: ['["healthcare"="physiotherapist"]', '["shop"="massage"]'], booking: true },
  { id: 'restaurant', ru: 'Рестораны', lead: 'restaurant', pl: 'restauracja', osm: ['["amenity"="restaurant"]'], booking: true },
  { id: 'accountant', ru: 'Бухгалтеры', lead: 'accounting office', pl: 'biuro rachunkowe', osm: ['["office"="accountant"]'], booking: false },
  { id: 'vet', ru: 'Ветеринары', lead: 'vet clinic', pl: 'gabinet weterynaryjny', osm: ['["amenity"="veterinary"]'], booking: true },
  { id: 'gallery', ru: 'Галереи', lead: 'art gallery', pl: 'galeria sztuki', osm: ['["tourism"="gallery"]'], booking: false },
];
