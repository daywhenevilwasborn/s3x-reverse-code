// The works the hub shows today: read once into an empty table; after that the table is the truth.
export interface SeedWork {
  slug: string;
  name: string;
  url: string;
  niche: string;
  folder: string;
  cover: string;
  usemeTitle: string;
  descPl: string;
  descEn: string;
}

const ROOT = 'D:/lab-showcase';

export const SEED: SeedWork[] = [
  { slug: "okwiat", name: "OKWIAT", url: "https://okwiat.pages.dev", niche: "Botanical cosmetics · shop", folder: `${ROOT}/demo-skincare`, cover: `${ROOT}/_covers169/okwiat.jpg`, usemeTitle: "OKWIAT — sklep z kosmetykami botanicznymi", descPl: "Stary telewizor w nocnej łące: wchodzisz w ekran, przełączasz kanały, a w środku jest sklep.", descEn: "An old TV in a night meadow: step into the screen, flip through the channels, and the shop is inside." },
  { slug: "velvet", name: "VELVET STATIC", url: "https://velvetstatic.pages.dev", niche: "Musician", folder: `${ROOT}/demo-music`, cover: `${ROOT}/_covers169/velvet.jpg`, usemeTitle: "VELVET STATIC — strona muzyka (EN)", descPl: "Cały pokój do słuchania w 3D: przeszukaj skrzynkę, opuść igłę, scratchuj płytę.", descEn: "A whole listening room in 3D: dig the crate, drop the needle, scratch the record." },
  { slug: "veilcast", name: "VEILCAST", url: "https://veilcast-1s7.pages.dev", niche: "Fashion brand", folder: `${ROOT}/demo-veilcast`, cover: `${ROOT}/_covers169/veilcast.jpg`, usemeTitle: "VEILCAST — marka odzieżowa (EN)", descPl: "Welon z ciekłego chromu spływa po modelce; scroll zamienia kolekcję w archiwum, a każdy ubiór w osobną stronę.", descEn: "A liquid-chrome veil drapes over the model; scroll turns the collection into an archive, and every piece into its own page." },
  { slug: "halden", name: "HALDEN", url: "https://halden-arch.pages.dev", niche: "Architecture studio", folder: `${ROOT}/demo-halden`, cover: `${ROOT}/_covers169/halden.jpg`, usemeTitle: "HALDEN — studio architektoniczne, strona 3D", descPl: "Wieża z klawiszy zamienia się w rysunki, potem we wstęgę projektów, a na końcu przelatujesz przez fasadę do wnętrza domu.", descEn: "A tower of keys turns into drawings, then a ribbon of projects, then you fly through the facade into the house." },
  { slug: "mirra", name: "MIRRA", url: "https://mirra-perfumy.pages.dev", niche: "Niche perfume", folder: `${ROOT}/demo-perfume`, cover: `${ROOT}/_covers169/mirra.jpg`, usemeTitle: "MIRRA — perfumy niszowe", descPl: "Dym idzie za kursorem, a kolekcja to koło z tłoczonego kamienia.", descEn: "Smoke follows the cursor, and the collection is a wheel of embossed stone." },
  { slug: "shear", name: "SHEAR", url: "https://shear.pages.dev", niche: "Barbershop · magazine", folder: `${ROOT}/demo-shear`, cover: `${ROOT}/_covers169/shear.jpg`, usemeTitle: "SHEAR — salon barberski jako magazyn 3D", descPl: "Hotelowy salon barberski jako błyszczący magazyn: wyłania się z piany, a strony przewracasz przeciągając je.", descEn: "A hotel barber salon as a glossy magazine: it rises out of foam, and you turn its pages by dragging them." },
  { slug: "doba", name: "DOBA", url: "https://doba-kawa.pages.dev", niche: "Coffee shop", folder: `${ROOT}/demo-coffee`, cover: `${ROOT}/_covers169/doba.jpg`, usemeTitle: "DOBA — kawiarnia z zamówieniami online", descPl: "Kawa, która idzie za zegarem: wlej własną rozetę, a potem zamów napój.", descEn: "A cup of coffee that follows the clock: pour your own latte art, then order the drink." },
  { slug: "ostrze", name: "OSTRZE", url: "https://ostrze-barber.pages.dev", niche: "Barbershop", folder: `${ROOT}/demo-barber`, cover: `${ROOT}/_covers169/ostrze.jpg`, usemeTitle: "OSTRZE — strona barbershopu (PL/EN)", descPl: "Przeciągasz ostrze po „przed i po”, a potem rezerwujesz dokładnie tę fryzurę w dwa stuknięcia.", descEn: "Drag the blade across a before-and-after, then book that exact haircut in two taps." },
  { slug: "ciemnia", name: "CIEMNIA", url: "https://ciemnia-foto.pages.dev", niche: "Photographer", folder: `${ROOT}/demo-photo`, cover: `${ROOT}/_covers169/ciemnia.jpg`, usemeTitle: "CIEMNIA — strona fotografa", descPl: "Nurkujesz w obiektyw, a potem jedno zdjęcie w trzech odbitkach: ciemnia, cyjanotypia, CMYK.", descEn: "Dive into the lens, then see one photo printed three ways: darkroom, cyanotype, CMYK." },
  { slug: "kreska", name: "KRESKA", url: "https://kreska-tatuaz.pages.dev", niche: "Tattoo studio", folder: `${ROOT}/demo-tattoo`, cover: `${ROOT}/_covers169/kreska.jpg`, usemeTitle: "KRESKA — studio tatuażu", descPl: "Narysowane studio jest menu, a film z igłą przewija się razem ze stroną.", descEn: "A hand-drawn studio is the menu, and the needle film plays as you scroll." },
];
