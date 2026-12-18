import { useEffect, useRef, useState } from 'react';
import axios from 'axios';

/** One GET whose result, or failure, the page shows; null while loading. */
export default function useResource(url, transform) {
  const [state, setState] = useState({ data: null, error: null });
  const transformRef = useRef(transform);
  useEffect(() => {
    let cancelled = false;
    setState({ data: null, error: null });
    axios.get(url)
      .then(({ data }) => { if (!cancelled) setState({ data: transformRef.current ? transformRef.current(data) : data, error: null }); })
      .catch(error => {
        console.error(`Error loading ${url}:`, error);
        if (!cancelled) setState({ data: null, error: true });
      });
    return () => { cancelled = true; };
  }, [url]);
  return state;
}
