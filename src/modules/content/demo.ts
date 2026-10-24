import { addDays } from '@shared/dates';
import type { AppContext } from '@main/core/context';
import type { ContentService } from './service';

export function seedContentDemo(ctx: AppContext, svc: ContentService): number {
  const today = svc.today();
  const posts = [
    svc.create({ title: 'Сигнал: тизер коллекции «Void»', platform: 'telegram', status: 'ready', plannedOn: today, plannedTime: '19:00', signalNumber: 41, notes: 'Короткий текст, одно фото, без хэштегов.' }),
    svc.create({ title: 'Закрытый показ бирок для Discord', platform: 'discord', status: 'draft', plannedOn: addDays(today, 1), plannedTime: '20:00', signalNumber: 42 }),
    svc.create({ title: 'Карусель: процесс шелкографии', platform: 'instagram', status: 'draft', plannedOn: addDays(today, 2), notes: '6 кадров, последний — дата дропа.' }),
    svc.create({ title: 'Ролик: распаковка партии', platform: 'tiktok', status: 'idea', plannedOn: addDays(today, 5) }),
    svc.create({ title: 'Страница дропа на сайте', platform: 'site', status: 'draft', plannedOn: addDays(today, 6), notes: 'Таймер, размерная сетка, форма предзаказа.' }),
    svc.create({ title: 'Сигнал: манифест бренда', platform: 'telegram', status: 'posted', plannedOn: addDays(today, -3), signalNumber: 40 }),
    svc.create({ title: 'Кейс: сайт пекарни (после сдачи)', platform: 'instagram', status: 'idea', notes: 'Ждём согласия клиента на публикацию.' }),
  ];
  for (const post of posts) ctx.demo.track('content_posts', post.id);
  return posts.length;
}
