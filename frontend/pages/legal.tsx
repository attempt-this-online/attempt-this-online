import Head from 'next/head';
import { useRouter } from 'next/router';

import Footer from 'components/footer';
import Navbar from 'components/navbar';

export default function Legal() {
  const { basePath } = useRouter();
  return (
    <>
      <Head><title>About this deployment – Attempt This Online</title></Head>
      <div className="min-h-screen flex flex-col pt-8 bg-white text-black dark:bg-gray-900 dark:text-white">
        <Navbar />
        <main className="px-4 md:container md:mx-auto grow">
          <h1 className="text-3xl font-bold mb-4">About this deployment</h1>
          <p className="mb-4">This is a browser-only fork, not the original hosted execution service.</p>
          <p className="mb-4">
            The app downloads runtime files and executes supported programs locally. It does not
            submit programs to a server for execution. Share links contain the program, input,
            and settings in the URL, so treat the URL as the data itself. The static host may log requests.
          </p>
          <p>Review shared programs before running them. The browser worker is not a security guarantee.</p>
          {process.env.NEXT_PUBLIC_LICENSE_INDEX === '1' && (
            <p className="mt-4"><a className="underline" href={`${basePath}/licenses/`}>Licenses &amp; Source</a></p>
          )}
        </main>
        <Footer />
      </div>
    </>
  );
}
