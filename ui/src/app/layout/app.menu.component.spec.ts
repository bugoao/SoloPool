import { ActivatedRoute, NavigationEnd, Router } from '@angular/router';
import { Observable, Subject } from 'rxjs';
import { AppMenuComponent } from './app.menu.component';

describe('AppMenuComponent route subscriptions', () => {
  function leaf(address: string) {
    const changes = new Subject<{ address: string }>();
    let subscribers = 0;
    return {
      changes,
      get subscribers() { return subscribers; },
      route: {
        outlet: 'primary',
        params: new Observable<{ address: string }>(observer => {
          subscribers++;
          const subscription = changes.subscribe(observer);
          observer.next({ address });
          return () => {
            subscribers--;
            subscription.unsubscribe();
          };
        })
      }
    };
  }

  it('keeps only the current route subscription across navigation and releases it on view disposal', () => {
    const events = new Subject<NavigationEnd>();
    const first = leaf('first');
    const second = leaf('second');
    const activeRoute = {
      root: { snapshot: { firstChild: { params: { address: 'initial' } } } },
      firstChild: first.route
    };
    const component = new AppMenuComponent(
      { events } as unknown as Router,
      activeRoute as unknown as ActivatedRoute
    );
    component.ngOnInit();
    const addresses: string[] = [];
    const subscription = component.model$.subscribe(model => addresses.push(model[0].items[0].routerLink[0]));

    expect(addresses).toEqual(['initial']);
    events.next(new NavigationEnd(1, '/first', '/first'));
    expect(first.subscribers).toBe(1);

    activeRoute.firstChild = second.route;
    events.next(new NavigationEnd(2, '/second', '/second'));
    expect(first.subscribers).toBe(0);
    expect(second.subscribers).toBe(1);
    first.changes.next({ address: 'obsolete' });
    second.changes.next({ address: 'current' });
    expect(addresses).toEqual(['initial', 'first', 'second', 'current']);

    events.next(new NavigationEnd(3, '/second?details=1', '/second?details=1'));
    expect(second.subscribers).toBe(1);
    subscription.unsubscribe();
    expect(second.subscribers).toBe(0);
  });
});
