import {
  Activity, Archive, ArrowRightLeft, Box, CalendarClock, ChartNoAxesCombined, Cloud,
  Database, ExternalLink, Globe2, KeyRound, Layers3, ListOrdered, Monitor,
  Network, Radio, RefreshCw, Router, Search, Server, ShieldCheck, StickyNote,
  Warehouse, Waypoints, Workflow, Zap,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { kindLabels } from '@zort/board'
import type { NodeKind } from '@zort/board'

export const commonGroups = ['Traffic', 'Services', 'Data and messaging', 'Notes'] as const
export const specializedGroups = ['Networking', 'Processing', 'Data infrastructure', 'Operations'] as const
export const technologyGroups = ['AWS', 'Databases and streaming', 'Runtime and routing'] as const

type Group = (typeof commonGroups)[number] | (typeof specializedGroups)[number] | (typeof technologyGroups)[number]
type Tone = 'client' | 'service' | 'database' | 'queue' | 'cache' | 'note'
type ComponentPresentation = {
  icon: LucideIcon
  tone: Tone
  description: string
  group: Group
}

const catalog: Record<NodeKind, ComponentPresentation> = {
  client: { icon: Monitor, tone: 'client', description: 'Browser or device', group: 'Traffic' },
  cdn: { icon: Globe2, tone: 'client', description: 'Cache content near users', group: 'Traffic' },
  'load-balancer': { icon: Network, tone: 'client', description: 'Distribute requests', group: 'Traffic' },
  'api-gateway': { icon: Router, tone: 'client', description: 'Route API traffic', group: 'Traffic' },
  service: { icon: Server, tone: 'service', description: 'Application or API', group: 'Services' },
  worker: { icon: Workflow, tone: 'service', description: 'Run background jobs', group: 'Services' },
  'external-service': { icon: ExternalLink, tone: 'service', description: 'Call an outside system', group: 'Services' },
  database: { icon: Database, tone: 'database', description: 'Persistent data', group: 'Data and messaging' },
  cache: { icon: Cloud, tone: 'cache', description: 'Fast reads', group: 'Data and messaging' },
  'object-storage': { icon: Archive, tone: 'database', description: 'Store files and blobs', group: 'Data and messaging' },
  queue: { icon: Layers3, tone: 'queue', description: 'Buffer jobs for consumers', group: 'Data and messaging' },
  'event-bus': { icon: Radio, tone: 'queue', description: 'Publish events to subscribers', group: 'Data and messaging' },
  note: { icon: StickyNote, tone: 'note', description: 'Decision or question', group: 'Notes' },
  dns: { icon: Globe2, tone: 'client', description: 'Resolve service names', group: 'Networking' },
  'reverse-proxy': { icon: ArrowRightLeft, tone: 'client', description: 'Forward inbound requests', group: 'Networking' },
  firewall: { icon: ShieldCheck, tone: 'client', description: 'Filter network traffic', group: 'Networking' },
  'service-mesh': { icon: Waypoints, tone: 'client', description: 'Manage service-to-service traffic', group: 'Networking' },
  'serverless-function': { icon: Zap, tone: 'service', description: 'Run code on demand', group: 'Processing' },
  scheduler: { icon: CalendarClock, tone: 'service', description: 'Trigger jobs on a schedule', group: 'Processing' },
  'stream-processor': { icon: Activity, tone: 'service', description: 'Process a stream of events', group: 'Processing' },
  'search-index': { icon: Search, tone: 'database', description: 'Find and rank records', group: 'Data infrastructure' },
  'data-warehouse': { icon: Warehouse, tone: 'database', description: 'Store data for analysis', group: 'Data infrastructure' },
  'change-data-capture': { icon: RefreshCw, tone: 'database', description: 'Capture changes from a database', group: 'Data infrastructure' },
  'distributed-log': { icon: ListOrdered, tone: 'queue', description: 'Retain events for replay', group: 'Data infrastructure' },
  'metrics-collector': { icon: ChartNoAxesCombined, tone: 'cache', description: 'Collect service metrics', group: 'Operations' },
  'secrets-manager': { icon: KeyRound, tone: 'cache', description: 'Store and retrieve secrets', group: 'Operations' },
  'amazon-ec2': { icon: Server, tone: 'service', description: 'Virtual server', group: 'AWS' },
  'aws-lambda': { icon: Zap, tone: 'service', description: 'Run functions on demand', group: 'AWS' },
  'amazon-s3': { icon: Archive, tone: 'database', description: 'Object storage', group: 'AWS' },
  'amazon-rds': { icon: Database, tone: 'database', description: 'Managed relational database', group: 'AWS' },
  'amazon-dynamodb': { icon: Layers3, tone: 'database', description: 'Managed NoSQL database', group: 'AWS' },
  'amazon-sqs': { icon: ListOrdered, tone: 'queue', description: 'Managed message queue', group: 'AWS' },
  'amazon-sns': { icon: Radio, tone: 'queue', description: 'Publish to subscribers', group: 'AWS' },
  'amazon-api-gateway': { icon: Router, tone: 'client', description: 'Route API requests', group: 'AWS' },
  'amazon-cloudfront': { icon: Globe2, tone: 'client', description: 'Content delivery network', group: 'AWS' },
  redis: { icon: Layers3, tone: 'cache', description: 'In-memory data store', group: 'Databases and streaming' },
  'apache-kafka': { icon: Workflow, tone: 'queue', description: 'Distributed event streaming', group: 'Databases and streaming' },
  postgresql: { icon: Database, tone: 'database', description: 'Relational database', group: 'Databases and streaming' },
  mongodb: { icon: Database, tone: 'database', description: 'Document database', group: 'Databases and streaming' },
  kubernetes: { icon: Waypoints, tone: 'service', description: 'Container orchestration', group: 'Runtime and routing' },
  nginx: { icon: ArrowRightLeft, tone: 'client', description: 'Web server and reverse proxy', group: 'Runtime and routing' },
}

const unknownComponent = { label: 'Component', icon: Box, tone: 'service' as const }

export function componentFor(kind: string) {
  if (!Object.hasOwn(catalog, kind)) return unknownComponent
  const knownKind = kind as NodeKind
  const { icon, tone } = catalog[knownKind]
  return { label: kindLabels[knownKind], icon, tone }
}

type CatalogItem = ComponentPresentation & { kind: NodeKind; label: string }
export const componentGroups: Partial<Record<Group, CatalogItem[]>> = {}

for (const kind of Object.keys(catalog) as NodeKind[]) {
  const item = catalog[kind]
  const group = componentGroups[item.group] ??= []
  group.push({ kind, label: kindLabels[kind], ...item })
}
