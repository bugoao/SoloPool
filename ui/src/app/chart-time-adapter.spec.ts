import './app.module';
import { Chart } from 'chart.js/auto';

describe('Chart time adapter', () => {
  for (const unit of ['hour', 'day'] as const) {
    it(`renders ${unit} ticks and parses UTC and offset timestamps`, () => {
      const labels = ['2026-11-26T00:00:00Z', '2026-11-27T08:00:00+08:00'];
      const canvas = document.createElement('canvas');
      const chart = new Chart(canvas, {
        type: 'line',
        data: { labels, datasets: [{ data: [10, 20] }] },
        options: {
          animation: false,
          responsive: false,
          scales: { x: { type: 'time', time: { unit } } },
        },
      });
      try {
        const scale = chart.scales['x'];
        expect(scale.parse(labels[0])).toBe(Date.parse(labels[0]));
        expect(scale.parse(labels[1])).toBe(Date.parse(labels[1]));
        const ticks = scale.ticks;
        expect(ticks.length).toBeGreaterThan(0);
        expect(ticks.every(tick => typeof tick.label === 'string' && tick.label.length > 0)).toBeTrue();
      } finally {
        chart.destroy();
      }
    });
  }
});
