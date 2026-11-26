import { Pipe, PipeTransform } from '@angular/core';
import { utcTimestamp } from '@solo-pool/shared';

@Pipe({
  standalone: false,
  name: 'dateAgo',
  pure: true
})
export class DateAgoPipe implements PipeTransform {

  transform(value: any): any {
    if (value) {
      const timestamp = utcTimestamp(value);
      if (!timestamp) return value;
      const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(timestamp)) / 1000));
      if (seconds < 29) // less than 30 seconds ago will show as 'Just now'
        return 'Just now';
      const intervals: { [key: string]: number } = {
        'year': 31536000,
        'month': 2592000,
        'week': 604800,
        'day': 86400,
        'hour': 3600,
        'minute': 60,
        'second': 1
      };
      let counter;
      for (const i in intervals) {
        const number = (seconds / intervals[i]).toFixed(1);
        counter = Math.floor(seconds / intervals[i]);
        
        if (counter > 0)
          return number + ' ' + i + 's'; // plural (2 days ago)
      }
    }
    return value;
  }

}
