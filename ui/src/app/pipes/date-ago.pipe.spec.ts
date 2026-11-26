import { DateAgoPipe } from './date-ago.pipe';

describe('DateAgoPipe', () => {
  it('create an instance', () => {
    const pipe = new DateAgoPipe();
    expect(pipe).toBeTruthy();
  });

  it('interprets timezone-less SQLite timestamps as UTC rather than local wall time', () => {
    jasmine.clock().install();
    try {
      jasmine.clock().mockDate(new Date('2026-11-26T08:45:51.000Z'));
      const pipe = new DateAgoPipe();
      expect(pipe.transform('2026-11-26 08:44:51')).toBe('1.0 minutes');
      expect(pipe.transform('2026-11-26T08:44:51.000Z')).toBe('1.0 minutes');
      expect(pipe.transform('2026-11-26T16:44:51+08:00')).toBe('1.0 minutes');
    } finally { jasmine.clock().uninstall(); }
  });
});
