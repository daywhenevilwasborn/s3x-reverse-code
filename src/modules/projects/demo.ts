import { addDays, toDayKey } from '@shared/dates';
import type { AppContext } from '@main/core/context';
import type { ProjectsService } from './service';

export function seedProjectsDemo(ctx: AppContext, svc: ProjectsService): number {
  const today = toDayKey(ctx.clock.now());
  const clients = [
    svc.saveClient({ name: 'Piekarnia Zakwas', contact: 'Marta, +48 600 000 111', email: 'marta@zakwas.example', notes: 'Решения принимает владелица, пишет по вечерам.' }),
    svc.saveClient({ name: 'Студия маникюра «Линия»', contact: 'Ольга, Telegram @demo_liniya', email: '', notes: 'Предпочитает голосовые, бюджет фиксированный.' }),
    svc.saveClient({ name: 'Northside Coffee Roasters', contact: 'Jonas', email: 'jonas@northside-roasters.example', notes: 'Pays in EUR, invoices at the end of the month.' }),
  ];
  for (const client of clients) ctx.demo.track('clients', client.id);

  const projects = [
    svc.create({
      clientId: clients[0]!.id,
      title: 'Одностраничник для пекарни',
      stage: 'design',
      price: 2400,
      currency: 'PLN',
      deadline: addDays(today, 1),
      links: [{ label: 'Figma', url: 'https://www.figma.com/file/demo-zakwas' }],
      invoiceNote: 'Предоплата 50% получена, остаток после сдачи.',
      paymentStatus: 'partial',
      notes: 'Меню, часы работы, карта, форма заказа тортов.',
    }),
    svc.create({
      clientId: clients[1]!.id,
      title: 'Сайт-визитка студии маникюра',
      stage: 'build',
      price: 1800,
      currency: 'PLN',
      deadline: addDays(today, 6),
      links: [{ label: 'Staging', url: 'https://liniya-staging.example' }],
      notes: 'Онлайн-запись через внешний сервис, прайс, галерея.',
    }),
    svc.create({
      clientId: clients[2]!.id,
      title: 'Landing page: winter blend',
      stage: 'review',
      price: 950,
      currency: 'EUR',
      deadline: addDays(today, 3),
      notes: 'Second round of edits on the hero section.',
    }),
    svc.create({
      title: 'Партия футболок S.3.X. «Void» — 30 шт',
      kind: 'order',
      stage: 'build',
      price: 4200,
      currency: 'PLN',
      deadline: addDays(today, 12),
      invoiceNote: 'Без счёта, внутренний заказ бренда.',
      notes: 'Печать: шелкография, 2 цвета. Проверить макет бирок.',
    }),
    svc.create({
      clientId: clients[0]!.id,
      title: 'Баннеры для соцсетей пекарни',
      stage: 'paid',
      price: 400,
      currency: 'PLN',
      deadline: addDays(today, -10),
      paymentStatus: 'paid',
    }),
  ];
  svc.addNote(projects[0]!.id, 'Клиент прислал фото витрины, нужно обработать до дизайна.');
  svc.addNote(projects[2]!.id, 'Jonas asked to replace the stock photo with their own shots.');
  for (const project of projects) {
    ctx.demo.track('projects', project.id);
  }
  return clients.length + projects.length;
}
