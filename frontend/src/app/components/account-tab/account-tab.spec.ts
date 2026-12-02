import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { I18nService } from '../../shared/i18n/i18n.service';
import { LibraryItem } from '../../shared/models/library.model';
import { Media } from '../../shared/models/media.model';
import { AccountTabComponent } from './account-tab';

const ITEMS: LibraryItem[] = [
  { id: 'a', source: 'upload', kind: 'audio', title: 'La chanson', originalName: 'a.mp3', folder: null, mimeType: 'audio/mpeg', size: 2048, duration: null, lastModified: null, createdAt: '' },
  { id: 'b', source: 'local', kind: 'video', title: 'Heat', originalName: 'heat.mkv', folder: null, mimeType: '', size: 2e9, duration: 10230, lastModified: null, createdAt: '' },
];
const page = (items: LibraryItem[], pages = 1) => ({ items, page: 1, limit: 5, total: items.length, pages, usedBytes: 2048, quotaBytes: 1e9 });

describe('AccountTabComponent (onglet « Mon compte »)', () => {
  let fixture: ComponentFixture<AccountTabComponent>;
  let http: HttpTestingController;
  let added: Media[];

  const root = () => fixture.nativeElement as HTMLElement;
  const items = () => Array.from(root().querySelectorAll<HTMLElement>('.item'));
  const button = (index: number) => items()[index].querySelector<HTMLButtonElement>('button')!;
  const listRequest = () => http.expectOne((request) => request.url === '/api/library');

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AccountTabComponent);
    added = [];
    fixture.componentInstance.added.subscribe((media) => added.push(media));
    fixture.detectChanges();
    const list = listRequest();
    expect(list.request.params.get('limit')).toBe('5');
    list.flush(page(ITEMS));
    fixture.detectChanges();
  });

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('liste la bibliothèque (cloud ou fichier local), avec un bouton « Ajouter » nommé pour chaque élément', () => {
    expect(items().map((item) => item.querySelector('b')?.textContent)).toEqual(['La chanson', 'Heat']);
    expect(items()[0].textContent).toContain('Dans le cloud · Audio · 2.0 Ko');
    expect(items()[1].textContent).toContain('Fichier local · Vidéo · 2:50:30');
    expect(button(1).getAttribute('aria-label')).toBe('Ajouter « Heat » au salon');
    expect(root().querySelector('a.manage')?.getAttribute('href')).toBe('/library');
  });

  it('ajout : POST add-to-room, message, « Dans le salon », et le média est transmis au salon', () => {
    button(0).click();
    fixture.detectChanges();
    expect(button(0).textContent?.trim()).toBe('Ajout…');
    expect(button(1).disabled).toBe(true); // un ajout à la fois

    http.expectOne({ method: 'POST', url: '/api/library/a/add-to-room' }).flush({ id: 'm1', title: 'La chanson' });
    fixture.detectChanges();

    expect(added.map((media) => media.id)).toEqual(['m1']);
    expect(items()[0].textContent).toContain('Dans le salon');
    expect(root().querySelector('.message.success')?.textContent?.trim()).toBe('« La chanson » est ajouté au salon.');
  });

  it('ajout refusé : le message du serveur (traduit), rien n’est transmis', () => {
    button(1).click();
    http.expectOne('/api/library/b/add-to-room').flush({ message: 'Élément inconnu' }, { status: 404, statusText: 'Not Found' });
    TestBed.inject(I18nService).use('en');
    fixture.detectChanges();

    expect(added).toEqual([]);
    expect(root().querySelector('.message.error')?.textContent?.trim()).toBe('Unknown item');
  });

  it('recherche : envoyée au serveur après la saisie ; aucun résultat, le message le dit', () => {
    const search = root().querySelector<HTMLInputElement>('input.search')!;
    search.value = ' concert ';
    search.dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(300);

    const request = listRequest();
    expect(request.request.params.get('q')).toBe('concert');
    expect(request.request.params.get('page')).toBe('1');
    request.flush(page([]));
    fixture.detectChanges();

    expect(root().querySelector('.empty')?.textContent?.trim()).toBe('Aucun élément ne correspond à « concert ».');
  });

  it('plusieurs pages : page suivante', () => {
    fixture.componentInstance.pages.set(2);
    fixture.detectChanges();
    root().querySelectorAll<HTMLButtonElement>('.pager button')[1].click();

    const next = listRequest();
    expect(next.request.params.get('page')).toBe('2');
    next.flush(page([ITEMS[0]], 2));
  });
});
