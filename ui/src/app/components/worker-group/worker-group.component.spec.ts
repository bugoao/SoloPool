import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { ActivatedRoute } from '@angular/router';
import { AppModule } from '../../app.module';
import { WorkerGroupComponent } from './worker-group.component';

describe('WorkerGroupComponent', () => {
  let fixture: ComponentFixture<WorkerGroupComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AppModule, HttpClientTestingModule],
      providers: [{
        provide: ActivatedRoute,
        useValue: { snapshot: { params: { address: 'bc1qtest', workerName: 'worker', workerId: 'session' } } }
      }]
    }).compileComponents();
    fixture = TestBed.createComponent(WorkerGroupComponent);
    fixture.detectChanges();
  });

  it('should render while statistics are loading', () => {
    expect(fixture.componentInstance).toBeTruthy();
    expect(fixture.nativeElement.textContent).toBeDefined();
  });
});
