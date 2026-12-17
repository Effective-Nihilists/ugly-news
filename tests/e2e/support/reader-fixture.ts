// The stories the reader e2e specs run against, shared by the seed script and
// the specs. Newest first: SEED_STORIES[0] is the first story in the list.

/** The local SQLite file the e2e dev server reads; set by playwright.config.ts. */
export const E2E_DB_PATH = process.env['UGLY_SQLITE_PATH'] ?? 'local/e2e.db';

/** The groups the test account subscribes to. */
export const SEED_GROUPS = ['top-news', 'tech', 'comics'];

export interface SeedStory {
  id: string;
  siteId: string;
  title: string;
  author?: string;
  paragraphs: string[];
  image: {
    src: string;
    w: number;
    h: number;
    state: 'ready' | 'pending' | 'failed';
  } | null;
  article: 'feed' | 'preview';
}

function picture(label: string, fill: string, w: number, h: number): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<rect width="${w}" height="${h}" fill="${fill}"/>` +
    `<text x="${w / 2}" y="${h / 2}" text-anchor="middle" dominant-baseline="middle" font-family="sans-serif" font-size="56" font-weight="700" fill="#fff">${label}</text>` +
    `</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const LONG = [
  'City officials voted on Tuesday to approve a network of protected bike lanes across the downtown core, ending a debate that has run for more than two years and drawn hundreds of residents to public meetings.',
  'The plan adds eleven miles of lanes separated from traffic by concrete curbs and planters. Work on the first stretch, along Main Street, starts in the spring and should take about four months.',
  'Supporters said the lanes would make cycling safer for children and older riders. Some shop owners worried about losing parking spaces, and the council agreed to review deliveries after six months.',
  'The project is paid for mostly by a state grant, with the rest coming from the city transport budget. A full map of the routes is on the city website.',
];

const SHORT = [
  'A quick look at the new handheld, which folds flat and weighs less than a paperback.',
];

function longText(topic: string): string[] {
  return [`${topic}.`, ...LONG];
}

export const SEED_STORIES: SeedStory[] = [
  {
    id: 'e2e_01',
    siteId: 'npr-news',
    title: 'Council approves new bike lanes downtown',
    author: 'Ana Ruiz',
    paragraphs: LONG,
    image: {
      src: picture('Bike lanes', '#2b6f5c', 1200, 800),
      w: 1200,
      h: 800,
      state: 'ready',
    },
    article: 'feed',
  },
  {
    id: 'e2e_02',
    siteId: 'the-verge',
    title: 'A story whose picture could not be prepared',
    paragraphs: longText('This story had a picture, but preparing it failed'),
    image: {
      src: 'https://example.invalid/missing.jpg',
      w: 1200,
      h: 800,
      state: 'failed',
    },
    article: 'feed',
  },
  {
    id: 'e2e_03',
    siteId: 'bbc-top-stories',
    title: 'Storm brings heavy rain to the coast',
    paragraphs: longText('Forecasters expect the rain to ease by the weekend'),
    image: null,
    article: 'feed',
  },
  {
    id: 'e2e_04',
    siteId: 'xkcd',
    title: 'Standards',
    paragraphs: ['A comic about yet another standard.'],
    image: {
      src: picture('Comic', '#444', 740, 400),
      w: 740,
      h: 400,
      state: 'ready',
    },
    article: 'feed',
  },
  {
    id: 'e2e_05',
    siteId: 'the-verge',
    title: 'Hands on with the folding handheld',
    paragraphs: SHORT,
    image: {
      src: picture('Handheld', '#6a3fb5', 1200, 900),
      w: 1200,
      h: 900,
      state: 'ready',
    },
    article: 'feed',
  },
  {
    id: 'e2e_06',
    siteId: 'npr-news',
    title: 'Only a preview: what the new budget means for schools',
    paragraphs: [
      'The budget adds money for teachers and school buildings. Read the full story on the publisher site.',
    ],
    image: null,
    article: 'preview',
  },
  {
    id: 'e2e_07',
    siteId: 'smbc',
    title: 'A comic whose picture is still being made',
    paragraphs: ['Today the comic is about a scientist and a cat.'],
    image: {
      src: picture('Pending', '#333', 800, 1000),
      w: 800,
      h: 1000,
      state: 'pending',
    },
    article: 'feed',
  },
  {
    id: 'e2e_08',
    siteId: 'bbc-top-stories',
    title: 'Museum opens a new wing for modern art',
    paragraphs: longText(
      'The wing doubles the space for paintings made after 1950',
    ),
    image: null,
    article: 'feed',
  },
  {
    id: 'e2e_09',
    siteId: 'the-verge',
    title: 'The phone that charges in five minutes',
    paragraphs: longText(
      'A new battery design promises a full charge in five minutes',
    ),
    image: null,
    article: 'feed',
  },
  {
    id: 'e2e_10',
    siteId: 'npr-news',
    title: 'Farmers markets stay open through the winter',
    paragraphs: longText('More towns are keeping their markets open all year'),
    image: null,
    article: 'feed',
  },
  {
    id: 'e2e_11',
    siteId: 'xkcd',
    title: 'Exploits of a mom',
    paragraphs: ['A comic about naming your child carefully.'],
    image: {
      src: picture('Comic two', '#555', 740, 300),
      w: 740,
      h: 300,
      state: 'ready',
    },
    article: 'feed',
  },
  {
    id: 'e2e_12',
    siteId: 'bbc-top-stories',
    title: 'Train line reopens after repairs',
    paragraphs: longText('Passengers can use the line again from Monday'),
    image: null,
    article: 'feed',
  },
];

/**
 * Other sites' versions of SEED_STORIES[0] (the same event), filed into its
 * group as the clustering pass would. They never show as cards of their own,
 * so the pages and counts above are unchanged: the lead card carries them.
 */
export const SEED_VERSIONS: SeedStory[] = [
  {
    id: 'e2e_01_v2',
    siteId: 'bbc-top-stories',
    title: 'Downtown to get protected cycle lanes after council vote',
    paragraphs: longText('Councillors backed eleven miles of separated lanes'),
    image: null,
    article: 'feed',
  },
  {
    id: 'e2e_01_v3',
    siteId: 'the-verge',
    title: 'The city finally said yes to protected bike lanes',
    paragraphs: longText('A two-year fight over curbs and parking ends'),
    image: null,
    article: 'feed',
  },
];
