// FilePond enforces these at runtime but omits them from its typings.
declare module "filepond" {
  interface FilePondOptions {
    maxFileSize?: string | number;
    acceptedFileTypes?: string[];
  }
}

export {};
