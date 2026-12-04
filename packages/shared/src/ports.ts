/**
 * What a listening port is, for the ports panel (SPEC F8): a name people recognise and whether it's a
 * web page (a link) or a service you connect to (Postgres, Redis, …: host:port to copy).
 */
export type PortInfo = { name: string; web: boolean; localOnly: boolean };

const SERVICES: Record<number, { name: string; web: boolean }> = {
  5432: { name: 'PostgreSQL', web: false },
  3306: { name: 'MySQL', web: false },
  6379: { name: 'Redis', web: false },
  27017: { name: 'MongoDB', web: false },
  5672: { name: 'RabbitMQ', web: false },
  15672: { name: 'RabbitMQ admin', web: true },
  11211: { name: 'Memcached', web: false },
  9200: { name: 'Elasticsearch', web: true },
  1025: { name: 'MailHog SMTP', web: false },
  8025: { name: 'MailHog', web: true },
  5555: { name: 'Flower (Celery)', web: true },
  4566: { name: 'LocalStack', web: true },
};
const PROCESSES: Record<string, { name: string; web: boolean }> = {
  postgres: SERVICES[5432]!,
  'redis-server': SERVICES[6379]!,
  mysqld: SERVICES[3306]!,
  mariadbd: { name: 'MariaDB', web: false },
  mongod: SERVICES[27017]!,
  memcached: SERVICES[11211]!,
};

export function describePort(p: {
  port: number;
  address: string;
  process: string | null;
  session?: string | null;
}): PortInfo {
  const localOnly = /^(127\.|\[?::1\]?$|\[::ffff:127\.)/.test(p.address);
  const known = (p.process ? PROCESSES[p.process] : undefined) ?? SERVICES[p.port];
  if (known) return { ...known, localOnly };
  // Dev servers run in tmux sessions named "<owner>-<purpose>" (SPEC §6.1): the purpose names them.
  if (p.session) {
    const m = /^([a-z0-9]+)-(.+)$/.exec(p.session);
    return { name: m ? `${m[2]} (${m[1]})` : p.session, web: true, localOnly };
  }
  return { name: p.process ?? `port ${p.port}`, web: true, localOnly };
}
