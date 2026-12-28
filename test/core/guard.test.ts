import { describe, expect, it } from 'vitest';
import { isAllowed, REFUSAL_MESSAGE } from '../../src/core/guard';
import { makeEnv } from '../helpers';

describe('isAllowed', () => {
  it('allows listed IDs on each platform', () => {
    const env = makeEnv({
      TELEGRAM_ALLOWED_USER_IDS: '1001,1002',
      SLACK_ALLOWED_USER_IDS: 'U1,U2',
      DISCORD_ALLOWED_USER_IDS: '2001',
    });
    expect(isAllowed('telegram', '1002', env)).toBe(true);
    expect(isAllowed('slack', 'U1', env)).toBe(true);
    expect(isAllowed('discord', '2001', env)).toBe(true);
  });

  it('denies IDs that are not listed', () => {
    const env = makeEnv({ TELEGRAM_ALLOWED_USER_IDS: '1001,1002' });
    expect(isAllowed('telegram', '9999', env)).toBe(false);
    expect(isAllowed('telegram', '100', env)).toBe(false); // no prefix match
  });

  it('does not share allowlists across platforms', () => {
    const env = makeEnv({ TELEGRAM_ALLOWED_USER_IDS: '1001', SLACK_ALLOWED_USER_IDS: 'U1', DISCORD_ALLOWED_USER_IDS: '2001' });
    expect(isAllowed('slack', '1001', env)).toBe(false);
    expect(isAllowed('discord', 'U1', env)).toBe(false);
    expect(isAllowed('telegram', '2001', env)).toBe(false);
  });

  it('denies everyone when the list is empty, blank or missing', () => {
    expect(isAllowed('telegram', '1001', makeEnv({ TELEGRAM_ALLOWED_USER_IDS: '' }))).toBe(false);
    expect(isAllowed('telegram', '1001', makeEnv({ TELEGRAM_ALLOWED_USER_IDS: '  , ,' }))).toBe(false);
    expect(isAllowed('telegram', '1001', makeEnv({ TELEGRAM_ALLOWED_USER_IDS: undefined }))).toBe(false);
    expect(isAllowed('telegram', '', makeEnv({ TELEGRAM_ALLOWED_USER_IDS: ',' }))).toBe(false);
  });

  it('trims whitespace around entries and the user id', () => {
    const env = makeEnv({ TELEGRAM_ALLOWED_USER_IDS: ' 1001 , 1002 ' });
    expect(isAllowed('telegram', '1002', env)).toBe(true);
    expect(isAllowed('telegram', ' 1001 ', env)).toBe(true);
  });

  it('has a fixed non-empty refusal message', () => {
    expect(REFUSAL_MESSAGE).toBe('Sorry, you are not authorized to use this bot.');
  });
});
