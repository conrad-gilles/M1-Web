import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { I18nService } from '../../shared/i18n/i18n.service';
import { LibraryItem } from '../../shared/models/library.model';
import { Media } from '../../shared/models/media.model';
import { LibraryPickerComponent } from './library-picker';

const ITEMS: LibraryItem[] = [
  { id: 'a', source: 'upload', kind: 'audio', title: 'La chanson', originalName: 'a.mp3', folder: null, mimeType: 'audio/mpeg', size: 2048, duration: null, lastModified: null, createdAt: '' },
  { id: 'b', source: 'local', kind: 'video', title: 'Heat', originalName: 'heat.mkv', folder: null, mimeType: '', size: 2e9, duration: 10230, lastModified: null, createdAt: '' },
];

describe('LibraryPickerComponent', () => {
  let fixture: ComponentFixture<LibraryPickerComponent>;
  let http: HttpTestingController;
  let added: Media[];

  const root = () => fixture.nativeElement as HTMLElement;
  const button = (index: number) => root().querySelectorAll<HTMLButtonElement>('.items button')[index];

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(LibraryPickerComponent);
    added = [];
    fixture.componentInstance.added.subscribe((media) => added.push(media));
    fixture.detectChanges();
    const list = http.expectOne((request) => request.url === '/api/library');
    expect(list.request.params.get('limit')).toBe('5');
    list.flush({ items: ITEMS, page: 1, limit: 5, total: 2, pages: 1, usedBytes: 2048, quotaBytes: 1e9 });
    fixture.detectChanges();
  });

  afterEach(() => {
    http.verify();
    localStorage.clear();
  });

  it('liste la bibliothèque, avec un bouton « Ajouter au salon » nommé pour chaque élément', () => {
    expect(Array.from(root().querySelectorAll('.items b')).map((b) => b.textContent)).toEqual(['La chanson', 'Heat']);
    expect(button(1).getAttribute('aria-label')).toBe('Ajouter « Heat » au salon');
    expect(root().querySelector('a')?.getAttribute('href')).toBe('/bibliotheque');
  });

  it('ajout : POST add-to-room, message, et le média est transmis au salon', () => {
    button(0).click();
    fixture.detectChanges();
    expect(button(0).textContent?.trim()).toBe('Ajout…');
    expect(button(1).disabled).toBe(true); // un ajout à la fois

    http.expectOne({ method: 'POST', url: '/api/library/a/add-to-room' }).flush({ id: 'm1', title: 'La chanson' });
    fixture.detectChanges();

    expect(added.map((media) => media.id)).toEqual(['m1']);
    expect(root().querySelector('.message.ok')?.textContent?.trim()).toBe('« La chanson » est ajouté au salon.');
  });

  it('ajout refusé : le message du serveur (traduit), rien n’est transmis', () => {
    button(1).click();
    http
      .expectOne('/api/library/b/add-to-room')
      .flush({ message: 'Élément inconnu' }, { status: 404, statusText: 'Not Found' });
    TestBed.inject(I18nService).use('en');
    fixture.detectChanges();

    expect(added).toEqual([]);
    expect(root().querySelector('.message.error')?.textContent?.trim()).toBe('Unknown item');
  });
});
