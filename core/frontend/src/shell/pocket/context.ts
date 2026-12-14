import { createContext, useContext } from 'react';

/** Vrai quand le composant est rendu dans le shell Pocket (vue mobile) : les modules adaptent leur mise en page. */
export const PocketContext = createContext(false);
export const useIsPocket = (): boolean => useContext(PocketContext);
