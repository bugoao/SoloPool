import 'chartjs-adapter-date-fns';

import { CommonModule } from '@angular/common';
import { NgModule, provideZoneChangeDetection } from '@angular/core';
import { providePrimeNG } from 'primeng/config';
import Aura from '@primeuix/themes/aura';
import { definePreset } from '@primeuix/themes';
import { ReactiveFormsModule } from '@angular/forms';
import { BrowserModule } from '@angular/platform-browser';

import { PrimeNGModule } from '../prime-ng.module';
import { AppRoutingModule } from './app-routing.module';
import { AppComponent } from './app.component';
import { DashboardComponent } from './components/dashboard/dashboard.component';
import { SplashComponent } from './components/splash/splash.component';
import { UserAgentLinkComponent } from './components/user-agent-link/user-agent-link.component';
import { WorkerGroupComponent } from './components/worker-group/worker-group.component';
import { WorkerComponent } from './components/worker/worker.component';
import { AppLayoutModule } from './layout/app.layout.module';
import { DateAgoPipe } from './pipes/date-ago.pipe';
import { HashSuffixPipe } from './pipes/hash-suffix.pipe';
import { NumberSuffixPipe } from './pipes/number-suffix.pipe';

const soloTheme = definePreset(Aura, {
  semantic: { primary: {
    50: '{blue.50}', 100: '{blue.100}', 200: '{blue.200}', 300: '{blue.300}',
    400: '{blue.400}', 500: '{blue.500}', 600: '{blue.600}', 700: '{blue.700}',
    800: '{blue.800}', 900: '{blue.900}', 950: '{blue.950}',
  } },
});



@NgModule({
  declarations: [
    AppComponent,
    SplashComponent,
    DashboardComponent,
    WorkerComponent,
    NumberSuffixPipe,
    DateAgoPipe,
    WorkerGroupComponent,
    HashSuffixPipe,
    UserAgentLinkComponent
  ],
  imports: [
    CommonModule,
    BrowserModule,
    AppRoutingModule,
    PrimeNGModule,
    AppLayoutModule,
    ReactiveFormsModule,
  ],
  providers: [
    provideZoneChangeDetection(),
    providePrimeNG({ theme: { preset: soloTheme, options: { darkModeSelector: '.app-dark' } } }),
  ],
  bootstrap: [AppComponent]
})
export class AppModule { }
