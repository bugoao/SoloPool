import { Component, Input } from '@angular/core';

@Component({
  standalone: false,
  selector: 'app-user-agent-link',
  templateUrl: './user-agent-link.component.html'
})
export class UserAgentLinkComponent {

  @Input('userAgent') userAgent!: string;

}
