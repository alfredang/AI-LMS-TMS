import assert from 'node:assert/strict';
import test from 'node:test';
import { formatClassVenue } from '../lib/class/classVenueRule';

const DEFAULT = '12 Woodlands Square, #07-86, Woods Square Tower 1, Singapore 737715';

test('a run with only floor, unit and postal code shows the tenant default venue', () => {
  assert.equal(
    formatClassVenue({ venue_floor: '07', venue_unit: '85-87', venue_postal_code: '737715' }, DEFAULT),
    DEFAULT,
  );
});

test('a run at the tenant premises with a messy SSG address shows the tenant default venue', () => {
  assert.equal(
    formatClassVenue({
      venue_block: '12', venue_street: 'WOODS SQUARE', venue_building: 'WOOD SQUARE',
      venue_floor: '07', venue_unit: '85-87', venue_postal_code: '737715',
    }, DEFAULT),
    DEFAULT,
  );
});

test('a run with no venue at all shows the tenant default venue', () => {
  assert.equal(formatClassVenue({}, DEFAULT), DEFAULT);
});

test('a run with a full address shows its own venue', () => {
  assert.equal(
    formatClassVenue({
      venue_block: '1', venue_street: 'Raffles Place', venue_building: 'One Raffles Place',
      venue_floor: '20', venue_unit: '01', venue_postal_code: '048616',
    }, DEFAULT),
    '1 Raffles Place, #20-01, One Raffles Place, Singapore 048616',
  );
});

test('a run at another postal code without a street keeps its own postal code', () => {
  assert.equal(
    formatClassVenue({ venue_floor: '03', venue_unit: '10', venue_postal_code: '608526' }, DEFAULT),
    '#03-10, Singapore 608526',
  );
});

test('no venue and no tenant default gives an empty string', () => {
  assert.equal(formatClassVenue({}, ''), '');
});
