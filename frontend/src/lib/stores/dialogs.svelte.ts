// The Add dialog and the channel dialog. AppShell holds both, so anything can open
// them, and nothing unmounts them on the way.

/* The views of the "+" Add modal (AddModal): one place for every way something
   comes into the reader. */
export type AddView = 'start' | 'web' | 'atmosphere' | 'newsletters' | 'file';

function createDialogsStore() {
  /** What the Add modal shows, or null when closed. */
  let addModalView = $state<AddView | null>(null);
  let addFeedModalInitialDid = $state<string | null>(null);
  let addSourceInitialValue = $state<string>('');
  let channelModalOpen = $state(false);
  let editingChannelId = $state<number | null>(null);
  let initialChannelType = $state<'feed' | 'saved' | null>(null);

  function openAddModal(view: AddView = 'start', initialValue = '') {
    addSourceInitialValue = initialValue;
    addFeedModalInitialDid = null;
    addModalView = view;
  }

  function closeAddModal() {
    addModalView = null;
    addFeedModalInitialDid = null;
    addSourceInitialValue = '';
  }

  function toggleAddModal() {
    if (addModalView) closeAddModal();
    else openAddModal();
  }

  // Entry points that already know what is being added open straight to its view.
  function openAddFeedModal(initialValue = '') {
    openAddModal('web', initialValue);
  }

  function openAddHandleModal(initialValue = '') {
    openAddModal('atmosphere', initialValue);
  }

  function openAddFeedModalForDid(did: string) {
    openAddModal('atmosphere');
    addFeedModalInitialDid = did;
  }

  /** Follow someone, by handle or DID. */
  function openAddPerson(id: string) {
    if (id.startsWith('did:')) openAddFeedModalForDid(id);
    else openAddHandleModal(id);
  }

  function openChannelModal(
    viewId: number | null = null,
    initialType: 'feed' | 'saved' | null = null
  ) {
    editingChannelId = viewId;
    initialChannelType = initialType;
    channelModalOpen = true;
  }

  function closeChannelModal() {
    channelModalOpen = false;
  }

  return {
    get addModalView() {
      return addModalView;
    },
    get addFeedModalInitialDid() {
      return addFeedModalInitialDid;
    },
    get addSourceInitialValue() {
      return addSourceInitialValue;
    },
    get channelModalOpen() {
      return channelModalOpen;
    },
    get editingChannelId() {
      return editingChannelId;
    },
    get initialChannelType() {
      return initialChannelType;
    },
    openAddModal,
    closeAddModal,
    toggleAddModal,
    openAddFeedModal,
    openAddFeedModalForDid,
    openAddHandleModal,
    openAddPerson,
    openChannelModal,
    closeChannelModal,
  };
}

export const dialogsStore = createDialogsStore();
