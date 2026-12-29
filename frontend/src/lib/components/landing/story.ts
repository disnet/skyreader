// The landing page's story: one article, followed from the moment it's saved
// to the day it's quoted in the reader's own notes. `StoryStage` draws each
// beat; `ArticleStory` lays the beats out. The articles are real (the same
// publications as the hero screenshot), quoted briefly; the readers around them,
// their notes and their posts are made up, and the stage is labelled as a sample.

export const STORY_ARTICLE = {
  title: 'Embrace Your Obsessions: Susan Orlean on the Antidote to the Meaninglessness of Life',
  site: 'themarginalian.org',
  url: 'https://www.themarginalian.org/2026/11/14/susan-orlean-orchid-thief/',
  author: 'Maria Popova',
  minutes: 5,
  para1:
    'Every great book, whatever its subject or genre or style, is about one thing only: the eternal question of what gives meaning to our tiny, transient lives.',
  before: '',
  passage:
    'And every answer given, however faintly whispered, points to one thing only: the quality of attention we pay to those lives.',
  after: '',
  closing:
    'a way of centering into our only task here: to fill our allotted days with maximum aliveness.',
  note: 'This is the opening for my talk.',
  /** Two more of the site's real posts, for the Follow beat. */
  more: [
    'J.R.R. Tolkien on Fairy Tales, Language, the Psychology of Fantasy, and Why There’s No Such Thing as Writing “For Children”',
    'How to Have Enough: Wendell Berry on Creativity and Love',
  ],
  next: {
    title: 'Digger Is Good, Notebooks, Please Be Weirder',
    site: 'craigmod.com',
    minutes: 8,
    note: 'The same idea from a notebook: pay that kind of attention to small things on paper.',
  },
} as const;

export interface StoryBeat {
  id: string;
  /** Where in Skyreader the stage is. */
  place: string;
  title: string;
  body: string;
  /** A quieter line under the body: a plan note, or a term explained. */
  aside?: string;
}

export const STORY_BEATS: StoryBeat[] = [
  {
    id: 'save',
    place: 'Saving',
    title: 'You find something worth reading and save it.',
    body: 'A link a friend posted, a newsletter, a tab you won’t get to today. Save it with one tap from your browser or your phone’s share sheet, or paste the link. Skyreader keeps a clean copy of the whole article.',
  },
  {
    id: 'queue',
    place: 'Queue',
    title: 'It waits for you in your queue.',
    body: 'Your Queue holds what you saved, with its full text, on every device. Ready to read, online and off, when you have time. When you’re done, it leaves the Queue and stays on your Shelf.',
  },
  {
    id: 'mark',
    place: 'Reader',
    title: 'You read it deeply with highlights and notes.',
    body: 'Highlight what matters to you and write why in the margin, the way you would in a book.',
  },
  {
    id: 'discuss',
    place: 'Discussion',
    title: 'See what others made of it.',
    body: 'Posts, notes and annotations about this article from around the web, gathered under it. Add your own if you like.',
  },
  {
    id: 'follow',
    place: 'Feeds',
    title: 'Liked the author? Follow them.',
    body: 'One tap under the title, and the author’s new posts come to you. Add the blogs, newsletters and YouTube channels you already love.',
    aside: 'Newsletters by email are part of the Supporter plan.',
  },
  {
    id: 'connect',
    place: 'Home',
    title: 'Then someone connects it to something new.',
    body: 'A few days later, another reader publicly links the article you read to a piece you hadn’t seen. One good article leads to another.',
    aside:
      'Connections come from Semble, where people collect and link what they read. You don’t need to use it to see them.',
  },
  {
    id: 'review',
    place: 'Review',
    title: 'Weeks later, it comes back to you.',
    body: 'Your review deck surfaces old highlights a few at a time, so what you note adds up.',
  },
  {
    id: 'cite',
    place: 'Your notes',
    title: 'Months later, it’s there when you write.',
    body: 'Your highlights and notes land in Obsidian or Zotero with the article’s author, link and date, ready to quote. Or export them all as Markdown.',
    aside: 'Syncing to Obsidian and Zotero is part of the Supporter plan; export is free.',
  },
];
