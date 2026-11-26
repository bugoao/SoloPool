import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { ActivatedRoute } from '@angular/router';
import { AppModule } from '../../app.module';
import { SplashComponent } from './splash.component';
import { Table } from 'primeng/table';
import { By } from '@angular/platform-browser';

describe('SplashComponent', () => {
  let fixture: ComponentFixture<SplashComponent>;
  let http: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AppModule, HttpClientTestingModule],
      providers: [{
        provide: ActivatedRoute,
        useValue: { snapshot: { params: { address: 'bc1qtest', workerName: 'worker', workerId: 'session' } } }
      }]
    }).compileComponents();
    fixture = TestBed.createComponent(SplashComponent);
    http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
  });

  it('should render while statistics are loading', () => {
    expect(fixture.componentInstance).toBeTruthy();
    expect(fixture.nativeElement.textContent).toBeDefined();
    expect(fixture.nativeElement.querySelector('.stratum-connection')).toBeNull();
  });

  it('retains network validation and hides connection details when no public URL is supplied', () => {
    fixture.componentInstance.address.setValue('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa');
    http.expectOne('/api/config').flush({ name: 'Solo Pool', network: 'regtest', stratumPort: 4444 });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('stratum+tcp://');
    expect(fixture.nativeElement.textContent).not.toContain('username:');
    expect(fixture.nativeElement.querySelector('.info')).toBeNull();
    expect(fixture.nativeElement.querySelector('.stratum-connection')).toBeNull();
    expect(fixture.componentInstance.address.invalid).toBeTrue();
    fixture.componentInstance.address.setValue('bcrt1qqurswpc8qurswpc8qurswpc8qurswpc8dxm0gk');
    expect(fixture.componentInstance.address.valid).toBeTrue();
  });

  for (const stratumPublicUrl of [null, '', ' \t ']) {
    it(`hides the connection hint for a blank public URL: ${JSON.stringify(stratumPublicUrl)}`, () => {
      http.expectOne('/api/config').flush({ name: 'Solo Pool', network: 'mainnet', stratumPort: 3333, stratumPublicUrl });
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.stratum-connection')).toBeNull();
      expect(fixture.nativeElement.textContent).not.toContain('stratum+tcp://');
    });
  }

  for (const stratumPublicUrl of ['stratum+tcp://mine.example.com:4333', 'stratum+tcp://[2001:db8::1]:4333']) {
    it(`shows the explicit public endpoint with its external port: ${stratumPublicUrl}`, () => {
      http.expectOne('/api/config').flush({ name: 'Solo Pool', network: 'regtest', stratumPort: 3333, stratumPublicUrl });
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.stratum-connection code').textContent).toBe(stratumPublicUrl);
      expect(fixture.nativeElement.textContent).not.toContain('username:');
      fixture.componentInstance.address.setValue('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa');
      expect(fixture.componentInstance.address.invalid).toBeTrue();
    });
  }

  it('accepts mainnet addresses when the server uses mainnet', () => {
    http.expectOne('/api/config').flush({ name: 'Solo Pool', network: 'mainnet', stratumPort: 4444 });
    fixture.detectChanges();
    fixture.componentInstance.address.setValue('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa');
    expect(fixture.componentInstance.address.valid).toBeTrue();
    fixture.componentInstance.address.setValue('bcrt1qqurswpc8qurswpc8qurswpc8qurswpc8dxm0gk');
    expect(fixture.componentInstance.address.invalid).toBeTrue();
  });

  it('paginates found blocks at ten rows instead of expanding with the full history', () => {
    http.expectOne('/api/config').flush({ name: 'Solo Pool', network: 'regtest', stratumPort: 3333 });
    const blocks = Array.from({ length: 26 }, (_, index) => ({ height: 126 - index, minerAddress: 'bcrt1qexample',
      worker: 'worker', sessionId: 'session', hash: String(index), status: 'active', confirmations: index + 1 }));
    http.expectOne('/api/info').flush({ blockData: blocks, userAgents: [], highScores: [], uptime: new Date().toISOString() });
    fixture.detectChanges();
    const table = fixture.debugElement.query(By.css('.found-blocks-table')).injector.get(Table);
    expect(table.paginator).toBeTrue();
    expect(table.rows).toBe(10);
    expect(fixture.nativeElement.querySelectorAll('.found-blocks-table tbody tr').length).toBe(10);
    table.first = 10;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.found-blocks-table tbody tr').length).toBe(10);
    expect(fixture.nativeElement.querySelector('.found-blocks-table tbody').textContent).toContain('116');
  });
});
