/**
 * Why each trade needs the AI front desk (18.11): what the firm does, why a missed call hurts it, what a job is worth and
 * a question to open with. Russian for the owner in REVERSE, English for the caller's desk (he improvises from it).
 * Job values are rough US market figures, said as «about», never promised to the owner.
 */
export interface NicheNote {
  /** top: urgent calls, a missed call is a lost job; good: owner on the job all day; later: smaller jobs or harder to reach */
  fit: 'top' | 'good' | 'later';
  ru: { name: string; what: string; why: string; worth: string; ask: string };
  en: { name: string; what: string; pain: string; worth: string; ask: string };
}

export const NICHE_NOTES: Record<string, NicheNote> = {
  hvac: {
    fit: 'top',
    ru: { name: 'Кондиционеры', what: 'Чинят и ставят кондиционеры.', why: 'Во Флориде без кондиционера жить нельзя. Сломался ночью — человек звонит всем подряд, заказ получает тот, кто ответил первым. Летом мастера завалены и трубку не берут.', worth: 'ремонт $150–500, замена $5 000+', ask: 'Кто берёт трубку, когда в жару звонят ночью?' },
    en: { name: 'AC repair', what: 'Fix and install air conditioning.', pain: 'In Florida a dead AC is an emergency. People call down the list and the first company that answers gets the job. In summer the techs are slammed and calls go to voicemail.', worth: 'a repair is about $150–500, a new system $5,000+', ask: 'In July, when someone’s AC dies at 9 pm, who picks up your phone?' },
  },
  plumber: {
    fit: 'top',
    ru: { name: 'Сантехники', what: 'Протечки, засоры, водонагреватели.', why: 'Протечка — паника. Сантехник с ключом под раковиной не ответит, а клиент через минуту звонит следующему.', worth: '$200–500 за вызов', ask: 'Когда вы под раковиной у клиента, кто отвечает на новые звонки?' },
    en: { name: 'Plumbers', what: 'Leaks, clogs, water heaters.', pain: 'A leak is panic. A plumber under a sink can’t answer, and the caller dials the next plumber a minute later.', worth: 'about $200–500 a call-out', ask: 'When you’re under someone’s sink, who answers the new calls?' },
  },
  water: {
    fit: 'top',
    ru: { name: 'Последствия потопа', what: 'Откачивают воду, сушат дом, помогают со страховкой.', why: 'Заливает ночью и после штормов. Платит страховая, поэтому заказы крупные: один пропущенный звонок — тысячи долларов.', worth: '$3 000–10 000, чаще через страховку', ask: 'Если в 2 ночи звонит человек с водой на полу — кто ответит?' },
    en: { name: 'Water damage', what: 'Extract water, dry the house, help with the insurance claim.', pain: 'Floods happen at night and after storms. Insurance pays, so jobs are big: one missed call can be thousands of dollars.', worth: 'about $3,000–10,000, often through insurance', ask: 'If someone calls at 2 am with water on the floor, who answers?' },
  },
  roofing: {
    fit: 'top',
    ru: { name: 'Кровля', what: 'Ремонт протечек, повреждения от шторма, новые крыши.', why: 'После шторма звонков в разы больше, чем людей. Хозяин на крыше не может говорить. Крупные заказы через страховку.', worth: 'ремонт $300–1 500, крыша $10 000+', ask: 'После шторма сколько звонков вы не успеваете взять?' },
    en: { name: 'Roofing', what: 'Leak repair, storm damage, new roofs.', pain: 'After a storm calls pour in faster than anyone can answer. The owner is up on a roof. Jobs are big and often through insurance.', worth: 'a repair about $300–1,500, a roof $10,000+', ask: 'After a storm, how many calls do you just not get to?' },
  },
  tree: {
    fit: 'top',
    ru: { name: 'Деревья после шторма', what: 'Спиливают упавшие и опасные деревья, расчищают после штормов.', why: 'После урагана звонков в десятки раз больше. Бригада с бензопилой трубку не слышит.', worth: '$500–2 000', ask: 'Во время сезона ураганов кто принимает звонки, пока бригада пилит?' },
    en: { name: 'Tree service', what: 'Remove fallen and dangerous trees, storm cleanup.', pain: 'After a hurricane calls jump tenfold. A crew running chainsaws doesn’t hear the phone.', worth: 'about $500–2,000 a job', ask: 'In hurricane season, who takes the calls while the crew is cutting?' },
  },
  garage: {
    fit: 'top',
    ru: { name: 'Гаражные ворота', what: 'Пружины, моторы, заклинившие ворота.', why: 'Ворота застряли — машину не выгнать, человеку надо прямо сейчас. Часто мастер один и он на выезде.', worth: '$200–400', ask: 'Когда вы на вызове, ваш телефон кто-то берёт?' },
    en: { name: 'Garage doors', what: 'Springs, openers, stuck doors.', pain: 'A stuck door means the car is trapped: they need someone now. Often it’s one tech, and he’s on a call.', worth: 'about $200–400', ask: 'When you’re out on a job, does anyone pick up your phone?' },
  },
  electrician: {
    fit: 'top',
    ru: { name: 'Электрики', what: 'Свет, щитки, розетки, генераторы.', why: 'Полдома без света — срочно. Электрик на объекте не может отвлечься на телефон.', worth: '$200–500', ask: 'Если полдома без света вечером — кто ответит?' },
    en: { name: 'Electricians', what: 'Outages, panels, outlets, generators.', pain: 'Half the house without power is urgent. An electrician on a live panel can’t take a call.', worth: 'about $200–500', ask: 'If someone loses power in half the house at night, who answers?' },
  },
  locksmith: {
    fit: 'top',
    ru: { name: 'Замки', what: 'Вскрытие дверей, замена замков, ключи от машин.', why: 'Человек стоит у двери — ждать не будет ни минуты. Осторожно: много посредников с номером 800, нужны настоящие местные мастера.', worth: '$75–150 за вскрытие', ask: 'Ночью, когда человек заперт снаружи, кто берёт трубку?' },
    en: { name: 'Locksmiths', what: 'Lockouts, lock changes, car keys.', pain: 'Someone locked out won’t wait a minute: the first one to answer gets it.', worth: 'about $75–150 a lockout', ask: 'At night, when someone’s locked out, who picks up?' },
  },
  towing: {
    fit: 'top',
    ru: { name: 'Эвакуаторы', what: 'Эвакуация, помощь на дороге.', why: 'Звонят круглосуточно, человек стоит на обочине. Подходят только маленькие фирмы: у крупных уже есть диспетчер.', worth: '$95–150 за вызов', ask: 'Кто отвечает, когда водитель за рулём эвакуатора?' },
    en: { name: 'Towing', what: 'Tows and roadside help.', pain: 'Calls come 24/7 from people stuck on the road. Small outfits only: the big ones already have dispatch.', worth: 'about $95–150 a tow', ask: 'Who answers when your driver is behind the wheel?' },
  },
  mold: {
    fit: 'top',
    ru: { name: 'Плесень', what: 'Проверка и удаление плесени.', why: 'Страшно и дорого, часто через страховку. Клиент звонит нескольким и выбирает того, кто ответил.', worth: 'проверка $150–300, работа $1 500+', ask: 'Сколько людей звонят вам и не дожидаются ответа?' },
    en: { name: 'Mold remediation', what: 'Mold testing and removal.', pain: 'Scary and expensive, often insurance. People call a few companies and go with whoever answers.', worth: 'an inspection about $150–300, the work $1,500+', ask: 'How many people call and never reach you?' },
  },
  septic: {
    fit: 'top',
    ru: { name: 'Септики', what: 'Откачка, ремонт септиков.', why: 'Засор септика — авария в доме. Водитель машины весь день в дороге.', worth: '$350–550 за откачку', ask: 'Когда вы на откачке, кто принимает аварийные звонки?' },
    en: { name: 'Septic', what: 'Pumping and repair of septic tanks.', pain: 'A backup is an emergency at home. The truck driver is on the road all day.', worth: 'about $350–550 a pump-out', ask: 'When you’re pumping a tank, who takes the emergency calls?' },
  },
  pool: {
    fit: 'good',
    ru: { name: 'Бассейны', what: 'Еженедельная чистка, позеленевшая вода, ремонт насосов.', why: 'Каждый клиент платит каждый месяц годами, поэтому даже один пропущенный звонок дорого обходится. Владелец весь день ездит по бассейнам.', worth: '$120–160 в месяц с клиента, годами', ask: 'Новый клиент на год — это почти $2 000. Сколько таких звонков уходит в автоответчик?' },
    en: { name: 'Pool service', what: 'Weekly cleaning, green pools, pump repair.', pain: 'Every customer pays monthly for years, so one missed call is a lot of money. The owner drives pool to pool all day.', worth: 'about $120–160 a month per customer, for years', ask: 'A new weekly customer is worth almost $2,000 a year. How many of those go to voicemail?' },
  },
  pest: {
    fit: 'good',
    ru: { name: 'Вредители', what: 'Термиты, тараканы, муравьи; планы на квартал.', why: 'Тоже подписка. Термиты пугают — клиент хочет решить сегодня. Осторожно: крупные сети с колл-центром не наши.', worth: '$130–200 за первый выезд, потом план', ask: 'Когда техник на обработке, кто записывает новых?' },
    en: { name: 'Pest control', what: 'Termites, roaches, ants; quarterly plans.', pain: 'Also a subscription. Termites scare people: they want someone today.', worth: 'about $130–200 first visit, then a plan', ask: 'When your tech is out treating a house, who books the new ones?' },
  },
  appliance: {
    fit: 'good',
    ru: { name: 'Ремонт техники', what: 'Холодильники, стиралки, посудомойки.', why: 'Сломался холодильник — еда портится, нужно срочно. Чаще всего мастер-одиночка.', worth: '$150–350', ask: 'Вы один работаете? Кто отвечает, пока вы чините?' },
    en: { name: 'Appliance repair', what: 'Fridges, washers, dishwashers.', pain: 'A dead fridge means food spoiling: it’s urgent. Usually a one-man shop.', worth: 'about $150–350', ask: 'Is it just you? Who answers while you’re fixing something?' },
  },
  rental: {
    fit: 'good',
    ru: { name: 'Управление арендой', what: 'Ведут дома туристов у Диснея: брони, уборка, ремонт.', why: 'Гости звонят ночью: не работает кондиционер, не открывается замок. Владельцы домов звонят спросить про управление. Для Орландо особенно.', worth: 'один дом под управлением — тысячи в год', ask: 'Когда гость звонит в полночь, кто ему отвечает?' },
    en: { name: 'Vacation rental managers', what: 'Run tourist homes near Disney: bookings, cleaning, repairs.', pain: 'Guests call at night (AC, door codes), and home owners call about management. Very Orlando.', worth: 'one managed home is thousands a year', ask: 'When a guest calls at midnight, who answers?' },
  },
  carpet: {
    fit: 'good',
    ru: { name: 'Чистка ковров', what: 'Ковры, мебель, пятна от животных.', why: 'Владелец сам на выезде с машиной. Клиенты звонят вечером после работы.', worth: '$150–300', ask: 'Вечером, когда люди звонят после работы, кто отвечает?' },
    en: { name: 'Carpet cleaning', what: 'Carpets, upholstery, pet stains.', pain: 'The owner is out with the truck. People call in the evening after work.', worth: 'about $150–300', ask: 'In the evening, when people call after work, who answers?' },
  },
  autorepair: {
    fit: 'later',
    ru: { name: 'Автосервисы', what: 'Ремонт машин.', why: 'Механик в яме, телефон звонит. Но у многих есть администратор.', worth: '$300–800', ask: 'Ваш администратор успевает брать все звонки?' },
    en: { name: 'Auto repair', what: 'Car repair.', pain: 'Mechanics are under cars while the phone rings, though many have a front desk.', worth: 'about $300–800', ask: 'Does your front desk get to every call?' },
  },
  handyman: {
    fit: 'later',
    ru: { name: 'Мастер на час', what: 'Мелкий ремонт по дому.', why: 'Работает один, руки заняты. Заказы мелкие — цена ресепшна ощутимее.', worth: '$150–400', ask: 'Пока вы работаете, кто отвечает новым клиентам?' },
    en: { name: 'Handyman', what: 'Small home repairs.', pain: 'Works alone with his hands full. Jobs are small, so the price matters more.', worth: 'about $150–400', ask: 'While you’re working, who answers new customers?' },
  },
  junk: {
    fit: 'later',
    ru: { name: 'Вывоз мусора', what: 'Вывоз мебели, расчистка гаражей.', why: 'Бригада грузит машину. Клиенты хотят «сегодня-завтра».', worth: '$150–600', ask: 'Кто отвечает, пока бригада грузит?' },
    en: { name: 'Junk removal', what: 'Furniture haul-away, garage cleanouts.', pain: 'The crew is loading the truck. Customers want it today or tomorrow.', worth: 'about $150–600', ask: 'Who answers while the crew is loading?' },
  },
  autoglass: {
    fit: 'later',
    ru: { name: 'Автостёкла', what: 'Замена и ремонт лобовых стёкол.', why: 'Выездные мастера в дороге. Часто через страховку.', worth: '$250–500', ask: 'Когда мастер на выезде, кто записывает?' },
    en: { name: 'Auto glass', what: 'Windshield replacement and chip repair.', pain: 'Mobile techs are on the road. Often insurance.', worth: 'about $250–500', ask: 'When your tech is out, who books the jobs?' },
  },
  lawn: {
    fit: 'later',
    ru: { name: 'Газоны', what: 'Стрижка, уход за двором.', why: 'Газонокосилка шумит — звонок не слышен. Подписка, но дешёвая.', worth: '$35–55 за визит, каждую неделю', ask: 'Вы слышите телефон, когда косите?' },
    en: { name: 'Lawn care', what: 'Mowing and yard care.', pain: 'Nobody hears a phone over a mower. Recurring, but cheap.', worth: 'about $35–55 a visit, weekly', ask: 'Can you even hear the phone while mowing?' },
  },
  washing: {
    fit: 'later',
    ru: { name: 'Мойка давлением', what: 'Мойка домов, дорожек, крыш.', why: 'Шумно, руки заняты. Заказы небольшие.', worth: '$100–400', ask: 'Пока вы моете, кто отвечает?' },
    en: { name: 'Pressure washing', what: 'Houses, driveways, roofs.', pain: 'Loud work, hands full. Smaller jobs.', worth: 'about $100–400', ask: 'While you’re washing, who answers?' },
  },
  cleaning: {
    fit: 'later',
    ru: { name: 'Уборка домов', what: 'Регулярная и генеральная уборка.', why: 'Владелец часто сам убирает. Звонки вечером.', worth: '$140–200 за уборку, часто регулярно', ask: 'Кто отвечает, пока вы на уборке?' },
    en: { name: 'House cleaning', what: 'Regular and deep cleaning.', pain: 'The owner is often cleaning too. Calls come in the evening.', worth: 'about $140–200 a clean, often recurring', ask: 'Who answers while you’re on a clean?' },
  },
  moving: {
    fit: 'later',
    ru: { name: 'Переезды', what: 'Местные и дальние переезды.', why: 'Звонки в выходные и вечером, бригада таскает мебель. Клиент звонит 3–4 фирмам.', worth: '$500–2 000', ask: 'Кто отвечает в субботу, когда все на переезде?' },
    en: { name: 'Movers', what: 'Local and long-distance moves.', pain: 'Calls come on weekends and evenings while the crew carries furniture. People call 3–4 movers.', worth: 'about $500–2,000', ask: 'Who answers on a Saturday when everyone is on a move?' },
  },
};

/** the trades in the order the caller reads them: urgent first */
export function nicheNotesEn(): { id: string; fit: NicheNote['fit']; name: string; what: string; pain: string; worth: string; ask: string }[] {
  const rank = { top: 0, good: 1, later: 2 };
  return Object.entries(NICHE_NOTES)
    .sort((a, b) => rank[a[1].fit] - rank[b[1].fit])
    .map(([id, n]) => ({ id, fit: n.fit, ...n.en }));
}
