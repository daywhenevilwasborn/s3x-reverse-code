import { addDays } from '@shared/dates';
import type { AppContext } from '@main/core/context';
import type { TasksService } from './service';

export function seedTasksDemo(ctx: AppContext, svc: TasksService): number {
  const today = svc.today();
  const project = (hint: string) => svc.resolveProject(hint);
  const tasks = [
    svc.create({ title: 'Отправить макет главной пекарне', dueOn: today, dueTime: '16:00', priority: 1, projectId: project('одностраничник') }),
    svc.create({ title: 'Проверить мобильную версию «Линии»', dueOn: today, priority: 2, projectId: project('сайт-визитка') }),
    svc.create({ title: 'Ответить Jonas по правкам hero', dueOn: addDays(today, -1), priority: 1, projectId: project('landing') }),
    svc.create({ title: 'Разобрать входящие и сигналы', dueOn: today, repeat: 'daily', priority: 3 }),
    svc.create({ title: 'Утвердить макет бирок для партии «Void»', dueOn: addDays(today, 2), priority: 2, projectId: project('партия') }),
    svc.create({ title: 'Еженедельный обзор воронки лидов', dueOn: addDays(today, 3), repeat: 'weekly', priority: 2 }),
    svc.create({ title: 'Обновить кейсы в портфолио', dueOn: addDays(today, 7), priority: 3 }),
    svc.create({ title: 'Найти типографию с шелкографией дешевле 25 зл/шт', priority: 3, notes: 'Сравнить минимум три предложения.' }),
  ];
  const done = svc.create({ title: 'Выставить счёт за баннеры', dueOn: addDays(today, -3), priority: 2 });
  svc.complete(done.id);
  for (const task of [...tasks, done]) ctx.demo.track('tasks', task.id);
  return tasks.length + 1;
}
