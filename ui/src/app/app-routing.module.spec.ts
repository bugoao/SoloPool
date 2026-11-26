import { LocationStrategy, PathLocationStrategy } from '@angular/common';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { RouterTestingModule } from '@angular/router/testing';
import { AppModule } from './app.module';
import { DashboardComponent } from './components/dashboard/dashboard.component';
import { WorkerGroupComponent } from './components/worker-group/worker-group.component';
import { WorkerComponent } from './components/worker/worker.component';

describe('Solo dashboard routes', () => {
  beforeEach(() => TestBed.configureTestingModule({
    imports: [AppModule, HttpClientTestingModule, RouterTestingModule]
  }));

  for (const [url, component, expectedParams] of [
    ['/app/bc1qtest', DashboardComponent, { address: 'bc1qtest' }],
    ['/app/bc1qtest/rack-a', WorkerGroupComponent, { address: 'bc1qtest', workerName: 'rack-a' }],
    ['/app/bc1qtest/rack-a/session-1', WorkerComponent,
      { address: 'bc1qtest', workerName: 'rack-a', workerId: 'session-1' }]
  ] as const) {
    it(`matches ${url} and inherits the miner address`, async () => {
      const router = TestBed.inject(Router);
      expect(await router.navigateByUrl(url)).toBeTrue();
      let leaf = router.routerState.snapshot.root;
      while (leaf.firstChild) {
        leaf = leaf.firstChild;
      }
      expect(leaf.component).toBe(component);
      expect(leaf.params).toEqual(expectedParams);
    });
  }
});

describe('Production location strategy', () => {
  beforeEach(() => TestBed.configureTestingModule({
    imports: [AppModule, HttpClientTestingModule]
  }));

  it('uses path URLs for the same-process SPA fallback', () => {
    expect(TestBed.inject(LocationStrategy)).toBeInstanceOf(PathLocationStrategy);
  });
});
